export function nativeCode(dir?: string): string;
export function stamp(gradle: string, now: Date, code: string): { text: string; build: number; version: string };
export function keepCode(dir?: string): void;
export function keptCode(dir?: string): string;
