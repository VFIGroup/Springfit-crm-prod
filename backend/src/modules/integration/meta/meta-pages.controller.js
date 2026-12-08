import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo } from '#utils/request.js';
import * as metaPages from './meta-pages.service.js';

export async function getIntegration(_req, res) {
  sendSuccess(res, { data: await metaPages.getMetaIntegration() });
}

export async function startLogin(req, res) {
  sendSuccess(res, { data: await metaPages.startLogin(req.user) });
}

export async function finishLogin(req, res) {
  const session = await metaPages.finishLogin(req.user, req.body);
  sendSuccess(res, { message: 'Signed in with Facebook', data: { session } });
}

export async function getLoginSession(req, res) {
  const session = await metaPages.getLoginSession(req.user, req.params.id);
  sendSuccess(res, { data: { session } });
}

export async function connectPages(req, res) {
  const pages = await metaPages.connectPages(req.user, req.body, getRequestInfo(req));
  sendSuccess(res, { statusCode: 201, message: 'Pages connected', data: { pages } });
}

export async function checkPage(req, res) {
  const page = await metaPages.checkPage(req.params.pageId, { subscribe: true });
  sendSuccess(res, { message: 'Checked', data: { page } });
}

export async function startImport(req, res) {
  const page = await metaPages.startImport(req.user, req.params.pageId, req.body, getRequestInfo(req));
  sendSuccess(res, { statusCode: 202, message: 'Import started', data: { page } });
}

export async function disconnectPage(req, res) {
  await metaPages.disconnectPage(req.user, req.params.pageId, getRequestInfo(req));
  sendSuccess(res, { message: 'Page disconnected' });
}
