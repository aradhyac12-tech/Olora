// Parsers that turn a dataset file into directory records. They only READ a file the operator supplies: the API never calls a third party while someone is searching.
// A record is never trusted just because it is in a dataset. Presence in ROR, for example, says an organisation has an identifier, not that a university is recognised.
export interface DirectoryRecord {
  sourceId: string; name: string; nameLocal?: string; altNames: string[]; countryCode: string; countryName?: string; region?: string; city?: string; website?: string;
  category?: 'university' | 'technical' | 'medical' | 'applied_sciences' | 'college' | 'specialised' | 'distance' | 'other'; ownership?: 'public' | 'private' | 'other';
  lifecycle?: 'active' | 'closed' | 'merged'; externalIds: Record<string, string>;
}
export interface SourceInfo { source: string; licence: string; parse(data: unknown): DirectoryRecord[] }

const asArr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string => (typeof x === 'string' ? x.trim() : '');

/** Hipo "university-domains-list" JSON. Licence of that repository is NOT stated in the files, so the importer refuses to run it without an explicit --licence from the operator. */
export const hipo: SourceInfo = {
  source: 'hipo', licence: 'operator-confirmed',
  parse(data) {
    const out: DirectoryRecord[] = [];
    for (const r of asArr(data) as Array<Record<string, unknown>>) {
      const name = str(r.name), cc = str(r.alpha_two_code).toUpperCase(), web = asArr(r.web_pages).map(str).find(Boolean) ?? '';
      out.push({ sourceId: `${cc}:${name}`, name, altNames: [], countryCode: cc, countryName: str(r.country) || undefined, region: str(r['state-province']) || undefined, website: web || undefined, externalIds: {} });
    }
    return out;
  },
};

/** ROR data dump (v2 schema JSON array, CC0 1.0). Only organisations typed "education" are read. Written from the published schema; not run against a real dump in this workspace. */
export const ror: SourceInfo = {
  source: 'ror', licence: 'CC0-1.0',
  parse(data) {
    const out: DirectoryRecord[] = [];
    for (const o of asArr(data) as Array<Record<string, unknown>>) {
      if (!asArr(o.types).includes('education')) continue;
      const names = asArr(o.names) as Array<{ value?: string; types?: string[]; lang?: string | null }>;
      const display = names.find((n) => n.types?.includes('ror_display')) ?? names.find((n) => n.types?.includes('label')) ?? names[0];
      const name = str(display?.value); if (!name) continue;
      const loc = (asArr(o.locations)[0] as { geonames_details?: { country_code?: string; country_name?: string; name?: string; country_subdivision_name?: string } } | undefined)?.geonames_details;
      const link = (asArr(o.links) as Array<{ type?: string; value?: string }>).find((l) => l.type === 'website');
      const ext: Record<string, string> = {};
      for (const e of asArr(o.external_ids) as Array<{ type?: string; all?: string[]; preferred?: string | null }>) { const v = e.preferred ?? e.all?.[0]; if (e.type && v) ext[e.type.toLowerCase()] = String(v); }
      const id = str(o.id); ext.ror = id.replace(/^https?:\/\/ror\.org\//, '');
      out.push({ sourceId: ext.ror, name, nameLocal: names.find((n) => n.types?.includes('label') && n.lang && n.value !== name)?.value, altNames: names.filter((n) => n.value && n.value !== name && (n.types?.includes('alias') || n.types?.includes('label') || n.types?.includes('acronym'))).map((n) => String(n.value)),
        countryCode: str(loc?.country_code).toUpperCase(), countryName: str(loc?.country_name) || undefined, region: str(loc?.country_subdivision_name) || undefined, city: str(loc?.name) || undefined, website: link?.value,
        lifecycle: o.status === 'inactive' ? 'closed' : o.status === 'withdrawn' ? 'closed' : 'active', externalIds: ext });
    }
    return out;
  },
};
export const SOURCES: Record<string, SourceInfo> = { hipo, ror };
