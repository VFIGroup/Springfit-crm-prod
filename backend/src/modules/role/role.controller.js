import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo } from '#utils/request.js';
import * as roleService from './role.service.js';

export function getPermissionCatalog(_req, res) {
  sendSuccess(res, { data: roleService.getPermissionCatalog() });
}

export async function listRoles(_req, res) {
  const roles = await roleService.listRoles();
  sendSuccess(res, { data: { roles } });
}

export async function getRole(req, res) {
  const role = await roleService.getRoleById(req.params.id);
  sendSuccess(res, { data: { role } });
}

export async function createRole(req, res) {
  const role = await roleService.createRole(req.user, req.body, getRequestInfo(req));
  sendSuccess(res, { statusCode: 201, message: 'Role created', data: { role } });
}

export async function updateRole(req, res) {
  const role = await roleService.updateRole(req.user, req.params.id, req.body, getRequestInfo(req));
  sendSuccess(res, { message: 'Role updated', data: { role } });
}

export async function deleteRole(req, res) {
  await roleService.deleteRole(req.user, req.params.id, getRequestInfo(req));
  sendSuccess(res, { message: 'Role deleted' });
}
