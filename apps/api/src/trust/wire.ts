// One place that builds the Slice 5.3 services, used by main.ts, the browser-test server and the integration tests.
import type { Logger } from '../introductions/logger.ts';
import type { IntroService, SearchPort } from '../server/app.ts';
import type { ConnectionService } from '../social/connections.ts';
import type { SafetyService } from '../social/safety.ts';
import type { SocialPool } from '../social/db.ts';
import type { TrustConfig } from './config.ts';
import { ContactService } from './contact.ts';
import { IdentityService, type IdentityProvider } from './identity.ts';
import { AffiliationService } from './affiliation.ts';
import { UniversityService } from '../university/service.ts';
import { TrustService } from './overview.ts';
import { ReportService } from '../moderation/reports.ts';
import { ModerationService } from '../moderation/review.ts';
import { restrictionGate } from '../moderation/gate.ts';
import { OpportunityService } from '../discovery/opportunities.ts';
import { FindingService } from '../discovery/finding.ts';
import { DiscoveryService } from '../discovery/service.ts';
import { InviteService } from '../growth/invites.ts';
import { OffnetService } from '../growth/offnet.ts';
import { CommunityService } from '../growth/communities.ts';
import { AnalyticsService, OnboardingService, OutcomeService } from '../growth/insights.ts';
import type { TrustDeps } from './routes.ts';
import { AdminMembersService } from '../admin/members.ts';
import { AppReleaseService } from '../admin/appRelease.ts';
import { PushService } from '../push/service.ts';
import { OwnContactService } from '../admin/contacts.ts';

export function buildTrust(pool: SocialPool, cfg: TrustConfig, d: { connections: ConnectionService; safety: SafetyService; intro: IntroService; search: SearchPort; logger?: Logger; identityProvider?: IdentityProvider | null }): TrustDeps {
  const { logger } = d, requireVerifiedContact = cfg.requireVerifiedContact;
  const identity = new IdentityService(pool, { logger, manualReview: cfg.identityManualReview, provider: d.identityProvider ?? null });
  return {
    contact: new ContactService(pool, cfg.mailer, logger), identity, affiliations: new AffiliationService(pool, cfg.mailer, logger), university: new UniversityService(pool, { logger, evidenceKey: cfg.evidenceKey ?? null, keyring: cfg.evidenceKeyring ?? null }), trust: new TrustService(pool, logger),
    reports: new ReportService(pool, d.safety, { logger }), moderation: new ModerationService(pool, logger),
    discovery: new DiscoveryService(pool, d.search, { logger, requireVerifiedContact }), finding: new FindingService(pool, cfg.contactKeys ?? null, logger), opportunities: new OpportunityService(pool, logger),
    invites: new InviteService(pool, d.connections, { logger, requireVerifiedContact }), offnet: new OffnetService(pool, d.intro, { logger, requireVerifiedContact }),
    communities: new CommunityService(pool, { logger, requireVerifiedContact }),
    onboarding: new OnboardingService(pool, { logger, contactVerificationAvailable: cfg.mailer.configured }), outcomes: new OutcomeService(pool, logger), analytics: new AnalyticsService(pool, logger),
    gate: restrictionGate(pool),
    members: new AdminMembersService(pool, logger), releases: new AppReleaseService(pool, cfg.apkStorage ?? null, logger), push: new PushService(pool, cfg.pusher ?? { configured: false, send: async () => 'retry' }, logger, cfg.webPusher), phone: new OwnContactService(pool, cfg.texter, cfg.mailer, cfg.telegram, logger),
    capabilities: { emailDelivery: cfg.mailer.configured, phoneDelivery: cfg.texter.configured, telegramSecret: cfg.telegram.secret, identityReview: identity.reviewMode, requireVerifiedContact, requireAccountSetup: cfg.requireAccountSetup },
  };
}
