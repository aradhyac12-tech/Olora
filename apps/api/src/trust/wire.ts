// One place that builds the Slice 5.3 services, used by main.ts, the browser-test server and the integration tests.
import { EmailDispatchService } from '../email/service.ts';
import type { Logger } from '../introductions/logger.ts';
import type { IntroService, SearchPort } from '../server/app.ts';
import type { ConnectionService } from '../social/connections.ts';
import type { SafetyService } from '../social/safety.ts';
import type { SocialPool } from '../social/db.ts';
import type { TrustConfig } from './config.ts';
import { ContactService } from './contact.ts';
import { IdentityService, type IdentityProvider } from './identity.ts';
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
import { ProblemService } from '../admin/problems.ts';
import { FeedbackService } from '../admin/feedback.ts';
import { ChecksService } from './checks/service.ts';
import { noVision } from '../vision/client.ts';
import { TapService } from '../tap/service.ts';
import { IdentityVerificationService } from './idv/service.ts';
import { keyringOf } from './sealed.ts';
import { DirectoryService } from '../directory/service.ts';
import { IDV_NONE } from './idv/config.ts';

export function buildTrust(pool: SocialPool, cfg: TrustConfig, d: { connections: ConnectionService; safety: SafetyService; intro: IntroService; search: SearchPort; logger?: Logger; identityProvider?: IdentityProvider | null; /** Pool for the scanner database role (SCAN_DATABASE_URL); see docs/PHASE4_2_SCANNER_PRIVILEGES.md */ scanPool?: SocialPool }): TrustDeps {
  const { logger } = d, requireVerifiedContact = cfg.requireVerifiedContact;
  const identity = new IdentityService(pool, { logger, manualReview: cfg.identityManualReview, provider: d.identityProvider ?? null });
  return {
    contact: new ContactService(pool, cfg.mailer, logger), identity, directory: new DirectoryService(pool, logger), trust: new TrustService(pool, logger),
    reports: new ReportService(pool, d.safety, { logger }), moderation: new ModerationService(pool, logger),
    discovery: new DiscoveryService(pool, d.search, { logger, requireVerifiedContact }), finding: new FindingService(pool, cfg.contactKeys ?? null, logger), opportunities: new OpportunityService(pool, logger),
    invites: new InviteService(pool, d.connections, { logger, requireVerifiedContact }), offnet: new OffnetService(pool, d.intro, { logger, requireVerifiedContact }),
    communities: new CommunityService(pool, { logger, requireVerifiedContact }),
    onboarding: new OnboardingService(pool, { logger, contactVerificationAvailable: cfg.mailer.configured }), outcomes: new OutcomeService(pool, logger), analytics: new AnalyticsService(pool, logger),
    idv: new IdentityVerificationService(pool, { cfg: cfg.idv ?? IDV_NONE, keyring: cfg.evidenceKeyring ?? (cfg.evidenceKey ? keyringOf(new Map([[1, cfg.evidenceKey]])) : null), logger, http: cfg.idvHttp }), gate: restrictionGate(pool),
    feedback: new FeedbackService(pool, logger),
    problems: new ProblemService(pool, { mail: cfg.mailer.configured, phonePush: cfg.pusher?.configured === true, browserPush: cfg.webPusher?.configured === true, documents: cfg.vision?.configured === true && !!(cfg.evidenceKeyring ?? cfg.evidenceKey) && !!cfg.idv?.fingerprintKey, files: !!cfg.apkStorage }, logger),
    checks: new ChecksService(pool, { vision: cfg.vision ?? noVision, keyring: cfg.evidenceKeyring ?? (cfg.evidenceKey ? keyringOf(new Map([[1, cfg.evidenceKey]])) : null), fingerprintKey: cfg.idv?.fingerprintKey ?? null, logger, auto: cfg.autoVerify ?? 'off' }), tap: new TapService(pool, d.connections, logger),
    members: new AdminMembersService(pool, logger), releases: new AppReleaseService(pool, cfg.apkStorage ?? null, logger), email: new EmailDispatchService(pool, cfg.mailer, { baseUrl: cfg.appBaseUrl ?? 'https://heyolora.com', logger, apiUrl: process.env.RENDER_EXTERNAL_URL ?? null, webhookSecret: cfg.mailWebhookSecret ?? null }), push: new PushService(pool, cfg.pusher ?? { configured: false, send: async () => 'retry' }, logger, cfg.webPusher), phone: new OwnContactService(pool, cfg.texter, cfg.mailer, cfg.telegram, logger),
    capabilities: { emailDelivery: cfg.mailer.configured, phoneDelivery: cfg.texter.configured, telegramSecret: cfg.telegram.secret, identityReview: identity.reviewMode, requireVerifiedContact, requireAccountSetup: cfg.requireAccountSetup },
  };
}
