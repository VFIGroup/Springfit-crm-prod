/** Client details recorded with sessions and audit log entries. */
export function getRequestInfo(req) {
  return { ip: req.ip, userAgent: req.get('user-agent') };
}
