/**
 * Who may do what with customers, products and warranties. Customers belong to the company, not
 * to a person, so there is no scope here: everyone in Account management sees every customer,
 * with phone, email and address masked unless they hold customer.contact.view (or reveal them).
 */
import { PERMISSIONS as P } from '#constants/permissions.js';
import { hasPermission } from '#utils/access-control.js';

const any = (actor, keys) => keys.some((key) => hasPermission(actor, key));

/** See customers, warranties and products. */
export const CUSTOMER_READERS = Object.freeze([
  P.CUSTOMER_VIEW,
  P.CUSTOMER_MANAGE,
  P.SERVICE_WORK,
  P.SERVICE_MANAGE,
  P.CLAIM_APPROVE,
  P.CLAIM_APPROVE_GOODWILL,
]);

/** Add customers and register warranties (a CCE does both while on a call). */
export const CUSTOMER_EDITORS = Object.freeze([P.CUSTOMER_MANAGE, P.SERVICE_WORK]);

export const canReadCustomers = (actor) => any(actor, CUSTOMER_READERS);
export const canSeeFullContact = (actor) => hasPermission(actor, P.CUSTOMER_CONTACT_VIEW);
export const canManageCustomers = (actor) => hasPermission(actor, P.CUSTOMER_MANAGE);
