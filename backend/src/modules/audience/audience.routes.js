/**
 * /api/v1/whatsapp/audience: WhatsApp → Audience & Segments, and the audience contract for
 * WhatsApp Campaigns (/campaign/...). Every route needs audience.view; changes need their own
 * permission (constants/permissions.js, "WhatsApp audience"). Responses are never cached: they
 * carry personal data.
 */
import { Router } from 'express';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '#middlewares/authorize.js';
import { exportLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo as info } from '#utils/request.js';
import * as audience from './audience.service.js';
import { runAudienceJob } from './audience.sync.js';
import * as campaign from './campaign-audience.service.js';
import * as consentImports from './consent-import.service.js';
import * as consentReports from './consent-report.service.js';
import * as wordings from './consent-wording.service.js';
import * as consent from './consent.service.js';
import * as imports from './import.service.js';
import * as segments from './segment.service.js';
import * as tags from './tag.service.js';
import { schemas as s } from './audience.validation.js';

const router = Router();
const can = (permission) => requirePermission(permission);

router.use(authenticate, can(P.AUDIENCE_VIEW), (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// ---- Overview and contacts --------------------------------------------------------------------

router.get('/config', validate(s.config), async (req, res) => {
  sendSuccess(res, { data: await audience.audienceConfig(req.user, req.query) });
});
router.get('/overview', validate(s.overview), async (req, res) => {
  sendSuccess(res, { data: await audience.overview(req.user, req.query) });
});
// "Refresh now": brings the audience up to date with leads, customers, orders and chats.
router.post('/sync', async (_req, res) => {
  const result = await runAudienceJob({ recount: segments.recountAllSegments });
  sendSuccess(res, { message: 'Audience updated', data: { result } });
});

router.get('/contacts', validate(s.contacts), async (req, res) => {
  sendSuccess(res, { data: await audience.listContacts(req.user, req.query) });
});
router.post(
  '/contacts/export',
  can(P.AUDIENCE_EXPORT),
  exportLimiter,
  validate(s.exportContacts),
  async (req, res) => {
    await audience.exportContacts(req.user, req.body, info(req), res);
  },
);
router.post('/contacts/tags', can(P.AUDIENCE_TAG_MANAGE), validate(s.tagContacts), async (req, res) => {
  sendSuccess(res, { message: 'Tags updated', data: await tags.tagContacts(req.user, req.body, info(req)) });
});
router.post(
  '/contacts/consent',
  can(P.AUDIENCE_SUPPRESSION_MANAGE),
  validate(s.consent),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Opt-out recorded',
      data: await consent.setConsent(req.user, req.body, info(req)),
    });
  },
);
router.get('/contacts/:id', validate(s.contact), async (req, res) => {
  sendSuccess(res, { data: await audience.getContact(req.user, req.params.id) });
});
router.post('/contacts/:id/reveal', can(P.AUDIENCE_CONTACT_REVEAL), validate(s.contact), async (req, res) => {
  sendSuccess(res, { data: await audience.revealContact(req.user, req.params.id, info(req)) });
});

// ---- Suppression ---------------------------------------------------------------------------------

router.get('/suppression', validate(s.suppressionList), async (req, res) => {
  sendSuccess(res, { data: await consent.listSuppression(req.user, req.query) });
});
router.post('/suppression', can(P.AUDIENCE_SUPPRESSION_MANAGE), validate(s.suppress), async (req, res) => {
  sendSuccess(res, {
    message: 'Added to the do-not-contact list',
    data: await consent.suppress(req.user, req.body, info(req)),
  });
});
router.post('/suppression/lift', can(P.AUDIENCE_SUPPRESSION_MANAGE), validate(s.lift), async (req, res) => {
  sendSuccess(res, {
    message: 'Removed from the do-not-contact list',
    data: await consent.liftSuppression(req.user, req.body, info(req)),
  });
});

// ---- Segments ------------------------------------------------------------------------------------

router.get('/segments', validate(s.segments), async (req, res) => {
  sendSuccess(res, { data: await segments.listSegments(req.user, req.query) });
});
router.post('/segments/preview', validate(s.previewSegment), async (req, res) => {
  sendSuccess(res, { data: await segments.previewSegment(req.user, req.body) });
});
router.post('/segments', can(P.AUDIENCE_SEGMENT_CREATE), validate(s.createSegment), async (req, res) => {
  const data = await segments.createSegment(req.user, req.body, info(req));
  sendSuccess(res, { statusCode: 201, message: 'Segment saved', data });
});
router.get('/segments/:id', validate(s.segment), async (req, res) => {
  sendSuccess(res, { data: await segments.getSegment(req.user, req.params.id) });
});
router.patch('/segments/:id', can(P.AUDIENCE_SEGMENT_EDIT), validate(s.updateSegment), async (req, res) => {
  sendSuccess(res, {
    message: 'Segment saved',
    data: await segments.updateSegment(req.user, req.params.id, req.body, info(req)),
  });
});
router.post(
  '/segments/:id/duplicate',
  can(P.AUDIENCE_SEGMENT_CREATE),
  validate(s.segment),
  async (req, res) => {
    const data = await segments.duplicateSegment(req.user, req.params.id, info(req));
    sendSuccess(res, { statusCode: 201, message: 'Segment duplicated', data });
  },
);
router.post(
  '/segments/:id/archive',
  can(P.AUDIENCE_SEGMENT_ARCHIVE),
  validate(s.segment),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Segment archived',
      data: await segments.setArchived(req.user, req.params.id, true, info(req)),
    });
  },
);
router.post(
  '/segments/:id/restore',
  can(P.AUDIENCE_SEGMENT_ARCHIVE),
  validate(s.segment),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Segment restored',
      data: await segments.setArchived(req.user, req.params.id, false, info(req)),
    });
  },
);
router.post('/segments/:id/recalculate', validate(s.segment), async (req, res) => {
  sendSuccess(res, { data: await segments.recalculate(req.user, req.params.id) });
});
router.post('/segments/:id/members', can(P.AUDIENCE_SEGMENT_EDIT), validate(s.members), async (req, res) => {
  const segment = await segments.findSegment(req.params.id);
  sendSuccess(res, {
    message: 'Members updated',
    data: await segments.changeMembers(req.user, segment, req.body, info(req)),
  });
});

// ---- Tags ------------------------------------------------------------------------------------------

router.get('/tags', validate(s.tags), async (req, res) => {
  sendSuccess(res, { data: await tags.listTags(req.user, req.query) });
});
router.post('/tags', can(P.AUDIENCE_TAG_MANAGE), validate(s.createTag), async (req, res) => {
  sendSuccess(res, {
    statusCode: 201,
    message: 'Tag created',
    data: await tags.createTag(req.user, req.body, info(req)),
  });
});
router.patch('/tags/:id', can(P.AUDIENCE_TAG_MANAGE), validate(s.updateTag), async (req, res) => {
  sendSuccess(res, {
    message: 'Tag saved',
    data: await tags.updateTag(req.user, req.params.id, req.body, info(req)),
  });
});

// ---- Imports ---------------------------------------------------------------------------------------

router.get('/imports/sample.csv', (_req, res) => {
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="audience-import-sample.csv"',
  });
  res.send(imports.sampleCsv());
});
router.get('/imports', can(P.AUDIENCE_IMPORT), validate(s.imports), async (req, res) => {
  sendSuccess(res, { data: await imports.listImports(req.user, req.query) });
});
router.post('/imports', can(P.AUDIENCE_IMPORT), validate(s.createImport), async (req, res) => {
  sendSuccess(res, { statusCode: 201, data: await imports.createImport(req.user, req.body, info(req)) });
});
router.get('/imports/:id', can(P.AUDIENCE_IMPORT), validate(s.importId), async (req, res) => {
  sendSuccess(res, { data: await imports.getImport(req.user, req.params.id) });
});
router.post('/imports/:id/rows', can(P.AUDIENCE_IMPORT), validate(s.importRows), async (req, res) => {
  sendSuccess(res, { data: await imports.addRows(req.user, req.params.id, req.body.rows) });
});
router.post('/imports/:id/commit', can(P.AUDIENCE_IMPORT), validate(s.importId), async (req, res) => {
  sendSuccess(res, {
    message: 'Import started',
    data: await imports.commitImport(req.user, req.params.id, info(req)),
  });
});
router.post('/imports/:id/cancel', can(P.AUDIENCE_IMPORT), validate(s.importId), async (req, res) => {
  sendSuccess(res, {
    message: 'Import cancelled',
    data: await imports.cancelImport(req.user, req.params.id, info(req)),
  });
});
router.get('/imports/:id/report.csv', can(P.AUDIENCE_IMPORT), validate(s.importId), async (req, res) => {
  const report = await imports.importReport(req.params.id);
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${report.filename}"`,
  });
  res.send(report.csv);
});

// ---- Consent collection (docs/whatsapp-audience.md, "Collecting consent") --------------------------

const csv = (res, report) => {
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${report.filename}"`,
  });
  res.send(report.csv);
};

router.get('/consent/analytics', validate(s.consentAnalytics), async (req, res) => {
  sendSuccess(res, { data: await consentReports.consentAnalytics(req.user, req.query) });
});
router.get('/consent/events', validate(s.consentEvents), async (req, res) => {
  sendSuccess(res, { data: await consentReports.listConsentEvents(req.user, req.query) });
});
router.get(
  '/consent/events.csv',
  can(P.AUDIENCE_EXPORT),
  exportLimiter,
  validate(s.consentEvents),
  async (req, res) => {
    csv(res, await consentReports.exportConsentEvents(req.user, req.query, info(req)));
  },
);
router.get('/consent/prompts', validate(s.consentPrompts), async (req, res) => {
  sendSuccess(res, { data: await consentReports.listConsentPrompts(req.user, req.query) });
});

router.get('/consent/wordings', validate(s.wordings), async (req, res) => {
  sendSuccess(res, { data: await wordings.listWordings(req.query) });
});
router.post(
  '/consent/wordings',
  can(P.AUDIENCE_CONSENT_MANAGE),
  validate(s.createWording),
  async (req, res) => {
    const data = await wordings.createWording(req.user, req.body, info(req));
    sendSuccess(res, { statusCode: 201, message: 'Wording saved as a new version', data });
  },
);
router.post(
  '/consent/wordings/:id/retire',
  can(P.AUDIENCE_CONSENT_MANAGE),
  validate(s.wording),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Wording retired',
      data: await wordings.retireWording(req.user, req.params.id, info(req)),
    });
  },
);
router.get('/consent/settings', async (_req, res) => {
  sendSuccess(res, { data: await wordings.listConsentSettings() });
});
router.patch(
  '/consent/settings/:brand',
  can(P.AUDIENCE_CONSENT_MANAGE),
  validate(s.consentSettings),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Consent settings saved',
      data: await wordings.updateConsentSettings(req.user, req.params.brand, req.body, info(req)),
    });
  },
);

router.get('/consent/imports/sample.csv', validate(s.consentSample), (req, res) => {
  csv(res, {
    filename: `consent-${req.query.kind === 'opt_out' ? 'opt-out' : 'opt-in'}-sample.csv`,
    csv: consentImports.consentImportSample(req.query.kind),
  });
});
// The list is for uploaders and approvers alike.
const canSeeConsentImports = requireAnyPermission(P.AUDIENCE_CONSENT_IMPORT, P.AUDIENCE_CONSENT_APPROVE);
router.get('/consent/imports', canSeeConsentImports, validate(s.consentImports), async (req, res) => {
  sendSuccess(res, { data: await consentImports.listConsentImports(req.user, req.query) });
});
router.post(
  '/consent/imports',
  can(P.AUDIENCE_CONSENT_IMPORT),
  validate(s.createConsentImport),
  async (req, res) => {
    const data = await consentImports.createConsentImport(req.user, req.body, info(req));
    sendSuccess(res, { statusCode: 201, data });
  },
);
router.get('/consent/imports/:id', canSeeConsentImports, validate(s.consentImport), async (req, res) => {
  sendSuccess(res, { data: await consentImports.getConsentImport(req.user, req.params.id, req.query) });
});
router.post(
  '/consent/imports/:id/rows',
  can(P.AUDIENCE_CONSENT_IMPORT),
  validate(s.consentImportRows),
  async (req, res) => {
    sendSuccess(res, { data: await consentImports.addConsentRows(req.user, req.params.id, req.body.rows) });
  },
);
router.post(
  '/consent/imports/:id/submit',
  can(P.AUDIENCE_CONSENT_IMPORT),
  validate(s.wording),
  async (req, res) => {
    sendSuccess(res, { data: await consentImports.submitConsentImport(req.user, req.params.id, info(req)) });
  },
);
router.post(
  '/consent/imports/:id/cancel',
  can(P.AUDIENCE_CONSENT_IMPORT),
  validate(s.wording),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Import cancelled',
      data: await consentImports.cancelConsentImport(req.user, req.params.id, info(req)),
    });
  },
);
router.post(
  '/consent/imports/:id/approve',
  can(P.AUDIENCE_CONSENT_APPROVE),
  validate(s.approveConsentImport),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Approved and applied',
      data: await consentImports.approveConsentImport(req.user, req.params.id, req.body, info(req)),
    });
  },
);
router.post(
  '/consent/imports/:id/reject',
  can(P.AUDIENCE_CONSENT_APPROVE),
  validate(s.rejectConsentImport),
  async (req, res) => {
    sendSuccess(res, {
      message: 'Import rejected',
      data: await consentImports.rejectConsentImport(req.user, req.params.id, req.body, info(req)),
    });
  },
);
router.get('/consent/imports/:id/report.csv', canSeeConsentImports, validate(s.wording), async (req, res) => {
  csv(res, await consentImports.consentImportReport(req.params.id));
});

// ---- Campaigns contract (docs/whatsapp-audience.md) --------------------------------------------------

router.get('/campaign/segments', validate(s.campaignSegments), async (req, res) => {
  sendSuccess(res, { data: await campaign.listCampaignSegments(req.user, req.query) });
});
router.get('/campaign/imports', validate(s.campaignSegments), async (req, res) => {
  sendSuccess(res, { data: await campaign.listCampaignImports(req.user, req.query) });
});
router.get('/campaign/segments/:id', validate(s.segment), async (req, res) => {
  sendSuccess(res, { data: await segments.getSegment(req.user, req.params.id) });
});
router.post('/campaign/preview', validate(s.campaignAudience), async (req, res) => {
  sendSuccess(res, { data: await campaign.previewAudience(req.user, req.body) });
});
router.post('/campaign/resolve', validate(s.campaignResolve), async (req, res) => {
  sendSuccess(res, { data: await campaign.resolveRecipients(req.user, req.body) });
});
router.post('/campaign/snapshots', can(P.CAMPAIGN_CREATE), validate(s.createSnapshot), async (req, res) => {
  const data = await campaign.createSnapshot(req.user, req.body, info(req));
  sendSuccess(res, { statusCode: 201, message: 'Campaign audience fixed', data });
});
router.get('/campaign/snapshots/:id', validate(s.snapshot), async (req, res) => {
  sendSuccess(res, { data: await campaign.getSnapshot(req.user, req.params.id) });
});
router.get('/campaign/snapshots/:id/recipients', validate(s.snapshotPage), async (req, res) => {
  sendSuccess(res, { data: await campaign.snapshotRecipients(req.user, req.params.id, req.query) });
});
router.get('/campaign/snapshots/:id/recheck', validate(s.snapshotPage), async (req, res) => {
  sendSuccess(res, { data: await campaign.recheckSnapshot(req.user, req.params.id, req.query) });
});
router.get('/campaign/snapshots/:id/summary', validate(s.snapshot), async (req, res) => {
  sendSuccess(res, { data: await campaign.recheckSummary(req.user, req.params.id) });
});

export default router;
