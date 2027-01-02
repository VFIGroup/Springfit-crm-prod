/**
 * Entry point: connects to MongoDB, starts the HTTP server, and shuts down cleanly.
 */
import { startSendStatus, stopSendStatus } from '#modules/whatsapp/send-status.js';
import { startTemplateSync, stopTemplateSync } from '#modules/whatsapp/template-library.js';
import { startAudienceSync, stopAudienceSync } from '#modules/audience/audience.sync.js';
import { cleanUpImports } from '#modules/audience/import.service.js';
import { cleanUpConsentImports } from '#modules/audience/consent-import.service.js';
import { startConsentPrompts, stopConsentPrompts } from '#modules/audience/consent-prompt.service.js';
import { recountAllSegments } from '#modules/audience/segment.service.js';
import { startCampaignEngine, stopCampaignEngine } from '#modules/whatsapp/campaign/campaign.engine.js';
import {
  startAutomationEngine,
  stopAutomationEngine,
} from '#modules/whatsapp/automation/automation.engine.js';
import { startHistoryImports, stopHistoryImports } from '#modules/whatsapp/history/history.worker.js';
import { startAiCallWorker, stopAiCallWorker } from '#modules/ai-call/ai-call.engine.js';
import { connectDatabase, disconnectDatabase } from '#config/database.js';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { startGoogleAdsReader, stopGoogleAdsReader } from '#modules/integration/google/google-ads.reader.js';
import { startInboundLeadWorker, stopInboundLeadWorker } from '#modules/integration/inbound-lead.worker.js';
import { startWhatsAppAi, stopWhatsAppAi } from '#modules/whatsapp/ai/ai.service.js';
import { startShopifySync, stopShopifySync } from '#modules/integration/shopify/shopify.sync.js';
import { startShopifyWorker, stopShopifyWorker } from '#modules/integration/shopify/shopify.worker.js';
import { backfillIvrCalls } from '#modules/ivr/ivr-backfill.js';
import { getIvrDesk } from '#modules/ivr/ivr-desk.js';
import { triggerIvrAssignment } from '#modules/ivr/ivr.service.js';
import { releaseHeldNotices, triggerDistribution } from '#modules/distribution/distribution.service.js';
import { startFollowUpReminders } from '#modules/lead/follow-up-reminder.js';
import { expireStaleTransfers } from '#modules/lead/lead-transfer.service.js';
import { ensureDefaultRoles } from '#modules/role/role.service.js';
import { markServerStarted, markServerStopped, startSystemMonitor } from '#modules/system/system-monitor.js';
import { startTicketJobs, stopTicketJobs } from '#modules/service/ticket-jobs.js';
import { startMorningVisitEmails } from '#modules/visit/visit-emails.js';
import { startVisitJobs, stopVisitJobs } from '#modules/visit/visit-jobs.js';
import { logStorageSetup } from '#services/file-storage.js';
import { refreshFreshStart } from '#modules/lead/fresh-start.js';
import { backgroundWorkDone, inBackground } from '#utils/background-work.js';
import { closeEventStreams } from '#utils/sse.js';
import { createApp } from './app.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;
const IDLE_SWEEP_MS = 50;

/** One line at startup saying whether Meta leads will flow, and what is missing if not. */
function logMetaSetup() {
  const { webhookEnabled, accessToken, pageBrands, formBrands } = config.meta;
  if (!webhookEnabled) {
    logger.info('Meta lead ads: off (set META_APP_SECRET and META_VERIFY_TOKEN to turn on)');
    return;
  }
  const missing = [];
  if (!accessToken) missing.push('META_ACCESS_TOKEN');
  if (pageBrands.size === 0 && formBrands.size === 0) missing.push('META_PAGE_BRANDS');
  if (missing.length > 0) {
    logger.warn(
      `Meta lead ads: webhook on, but leads are held until ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} set`,
    );
  } else {
    logger.info(`Meta lead ads: on (${pageBrands.size} page(s) mapped to brands)`);
  }
}

async function start() {
  await connectDatabase();
  await ensureDefaultRoles();
  await getIvrDesk(); // creates the IVR desk team on first start
  await refreshFreshStart(); // which leads sales staff see (Developer → Fresh start)

  const app = createApp();
  const server = app.listen(config.port, (error) => {
    if (error) {
      logger.fatal({ err: error }, `Could not start server on port ${config.port}`);
      process.exit(1);
    }
    logger.info(`SpringFit CRM API running on port ${config.port} (${config.env})`);
    logMetaSetup();
    logStorageSetup().catch(() => {});
  });

  // Call history for IVR leads that came in before calls were stored one by one (only adds records).
  backfillIvrCalls()
    .then(({ calls, leads }) => {
      if (calls > 0) logger.info(`IVR desk: rebuilt ${calls} call(s) of call history for ${leads} lead(s)`);
    })
    .catch((error) => logger.error({ err: error }, 'IVR call history backfill failed'));

  // Turns queued lead notifications (Meta webhooks, Google Ads) into leads, in the background.
  startInboundLeadWorker();
  startWhatsAppAi();
  startSendStatus();
  // WhatsApp → Templates: reads each brand's templates from Meta every 15 minutes (read-only).
  startTemplateSync();
  // WhatsApp → Audience: contacts follow leads, customers, orders and chats (every minute).
  startAudienceSync({
    recount: recountAllSegments,
    cleanUp: async (now) => ({ ...(await cleanUpImports(now)), consent: await cleanUpConsentImports(now) }),
  });
  // Automatic WhatsApp consent requests: does nothing unless a brand turned them on (off by default).
  startConsentPrompts();
  // WhatsApp campaigns: sends running ones in the background (nothing while WHATSAPP_CAMPAIGNS_MODE=off).
  startCampaignEngine();
  // WhatsApp automations: journeys from orders, leads and messages (nothing while WHATSAPP_AUTOMATIONS_MODE=off).
  startAutomationEngine();
  // Old WhatsApp chats from ConvertWay: goes on with imports a restart cut off (never sends anything).
  startHistoryImports();
  // Bolna AI calls: results, matching, and calls it places (nothing without BOLNA_API_KEY).
  startAiCallWorker();
  // Reads Google Ads lead form submissions every few minutes (once connected).
  if (startGoogleAdsReader()) {
    const { customerIds, pollIntervalMs } = config.google.ads;
    logger.info(
      `Google Ads leads: reading ${customerIds.length} account(s) every ${pollIntervalMs / 60000} min ` +
        '(once connected: npm run google -- connect)',
    );
  }

  // Online store orders: webhooks are applied in the background, and every few hours a catch-up
  // reads what changed in each store (picks up anything a webhook missed).
  if (startShopifyWorker() && startShopifySync()) {
    const { stores, syncIntervalMs } = config.shopify;
    logger.info(
      `Shopify orders: ${stores.length} store(s) (${stores.map((store) => store.brand).join(', ')}), ` +
        `catch-up every ${syncIntervalMs / 60000} min`,
    );
  }

  // Emails Super Admins when something breaks (integrations, lead queue, database, crashes).
  markServerStarted().catch((error) => logger.error({ err: error }, 'Could not record server start'));
  startSystemMonitor();

  // 9 am IST: everyone with callbacks due today (or overdue) gets the list by email.
  startFollowUpReminders();

  // Field visits: planned visits from beat plans, missed visits, and closing days left open.
  startVisitJobs();
  startTicketJobs();

  // 8 am IST: each field executive with planned visits today gets the list by email.
  startMorningVisitEmails();

  // Expire unanswered transfer requests (and tell the senders) even when nobody is looking.
  const transferExpiry = setInterval(
    () => {
      inBackground(expireStaleTransfers()).catch((error) =>
        logger.error({ err: error }, 'Transfer expiry failed'),
      );
    },
    5 * 60 * 1000,
  );
  transferExpiry.unref();

  // Automatic lead distribution (does nothing while it's switched off): picks up leads that
  // waited for a free person, or for someone to join a team. Once office hours start, it also sends
  // the summaries of leads given out overnight. The IVR desk's own rotation runs on the same beat
  // (calls waiting for someone to come online).
  const releaseNotices = () =>
    inBackground(releaseHeldNotices()).catch((error) =>
      logger.error({ err: error }, 'Could not send held lead notices'),
    );
  const distribution = setInterval(() => {
    refreshFreshStart();
    triggerDistribution();
    triggerIvrAssignment();
    releaseNotices();
  }, 30 * 1000);
  distribution.unref();
  triggerDistribution();
  triggerIvrAssignment();

  // Keep idle connections open longer than typical load balancers (AWS ALB: 60s)
  // to avoid intermittent 502 errors.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let isShuttingDown = false;

  /**
   * Stops accepting connections and resolves when the requests in progress have been answered.
   * Live streams never end by themselves, so they are closed (browsers reconnect to the new
   * process). nginx keeps used connections open for the next request, so those are closed as they
   * fall idle.
   */
  function finishRequests() {
    return new Promise((resolve) => {
      const idleSweep = setInterval(() => server.closeIdleConnections(), IDLE_SWEEP_MS);
      server.close(() => {
        clearInterval(idleSweep);
        resolve();
      });
      const streams = closeEventStreams();
      if (streams > 0) logger.info(`Closed ${streams} live stream(s)`);
    });
  }

  /** No new background rounds. Resolves when the item each worker holds is finished and recorded. */
  function stopWorkers() {
    clearInterval(transferExpiry);
    clearInterval(distribution);
    stopVisitJobs();
    stopTicketJobs();
    stopWhatsAppAi();
    stopSendStatus();
    stopTemplateSync();
    stopAudienceSync();
    stopConsentPrompts();
    stopAutomationEngine();
    stopShopifySync();
    stopAiCallWorker();
    return Promise.all([
      stopGoogleAdsReader(),
      stopInboundLeadWorker(),
      stopCampaignEngine(),
      stopShopifyWorker(),
      stopHistoryImports(),
    ]);
  }

  // Stop accepting new requests, let in-flight requests and background work finish, then close the
  // DB. The port is closed meanwhile, so everything here adds to a restart's downtime.
  async function shutdown(reason, exitCode = 0) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.info({ reason }, 'Shutting down gracefully…');
    // A deliberate stop (deploy, restart) isn't a crash; crashes skip this. Saved first, in case
    // the forced exit below comes before the rest is done.
    const stopped = exitCode === 0 ? markServerStopped().catch(() => {}) : Promise.resolve();

    setTimeout(() => {
      logger.error('Shutdown timed out, forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    try {
      await Promise.all([finishRequests(), stopWorkers()]);
      await backgroundWorkDone(); // e.g. emails about a lead that just came in
      await stopped;
      await disconnectDatabase();
      logger.info('Shutdown finished');
    } catch (error) {
      logger.error({ err: error }, 'Shutdown did not finish cleanly');
    } finally {
      process.exit(exitCode);
    }
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason }, 'Unhandled promise rejection');
    shutdown('unhandledRejection', 1);
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'Uncaught exception');
    shutdown('uncaughtException', 1);
  });
}

start().catch((error) => {
  logger.fatal({ err: error }, 'Failed to start server');
  process.exit(1);
});
