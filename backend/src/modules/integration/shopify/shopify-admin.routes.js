/**
 * Staff pages for online store orders, mounted at /api/v1/shopify:
 *   GET   /skus                  item codes (waiting for a product, linked, no warranty)
 *   PATCH /skus/:id              link to a product, or mark "no warranty"
 *   POST  /skus/:id/product      add a catalog product from the code and link it
 *   GET   /groups                codes grouped by product (every size of a product in one row)
 *   POST  /groups/resolve        link whole groups to a product (new or existing), or "no warranty"
 *   GET   /orders/no-customer    orders that came without a usable phone
 *   POST  /orders/:id/customer   give such an order its customer
 * Store status for Super Admins is under /integrations/shopify (integration.routes.js).
 */
import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { SERVICE_BRAND_KEYS } from '#constants/service.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { CUSTOMER_READERS } from '#modules/customer/customer.access.js';
import { productFields } from '#modules/customer/customer.validation.js';
import { sendSuccess } from '#utils/api-response.js';
import { idParams, objectId } from '#utils/validation.js';
import * as service from './shopify.service.js';

const readers = requireAnyPermission(...CUSTOMER_READERS);
const managers = requirePermission(P.CUSTOMER_MANAGE);

const listSkusSchema = {
  query: z.object({
    state: z.enum(['waiting', 'linked', 'no_warranty']).default('waiting'),
    brand: z.enum(SERVICE_BRAND_KEYS).optional(),
    q: z.string().trim().max(80).optional(),
  }),
};
const updateSkuSchema = {
  params: idParams('Item code id'),
  body: z
    .object({ productId: objectId('Product id').nullable().optional(), noWarranty: z.boolean().optional() })
    .refine((body) => body.productId !== undefined || body.noWarranty !== undefined, 'Nothing to change'),
};
// The brand comes from the code itself.
const createProductSchema = {
  params: idParams('Item code id'),
  body: z.object(productFields).omit({ brand: true, active: true }),
};
const listGroupsSchema = listSkusSchema;
const resolveGroupsSchema = {
  body: z
    .object({
      brand: z.enum(SERVICE_BRAND_KEYS),
      keys: z.array(z.string().trim().min(1).max(300)).min(1).max(200),
      action: z.enum(['product', 'no_warranty', 'undo_no_warranty']),
      productId: objectId('Product id').optional(),
      product: z
        .object(productFields)
        .pick({ name: true, category: true, warrantyMonths: true, fullCoverMonths: true })
        .optional(),
    })
    .refine(
      (body) => body.action !== 'product' || Boolean(body.productId) !== Boolean(body.product),
      'Choose a product, or give the new product’s name and warranty',
    ),
};
const attachCustomerSchema = {
  params: idParams('Order id'),
  body: z.object({ customerId: objectId('Customer id') }),
};

const router = Router();
router.use(authenticate, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/skus', readers, validate(listSkusSchema), async (req, res) => {
  sendSuccess(res, { data: await service.listSkus(req.user, req.query) });
});
router.patch('/skus/:id', managers, validate(updateSkuSchema), async (req, res) => {
  sendSuccess(res, { message: 'Saved', data: await service.updateSku(req.user, req.params.id, req.body) });
});
router.post('/skus/:id/product', managers, validate(createProductSchema), async (req, res) => {
  const data = await service.createProductForSku(req.user, req.params.id, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Product added and linked', data });
});
router.get('/groups', readers, validate(listGroupsSchema), async (req, res) => {
  sendSuccess(res, { data: await service.listGroups(req.user, req.query) });
});
router.post('/groups/resolve', managers, validate(resolveGroupsSchema), async (req, res) => {
  sendSuccess(res, { message: 'Saved', data: await service.resolveGroups(req.user, req.body) });
});
router.get('/orders/no-customer', managers, async (_req, res) => {
  sendSuccess(res, { data: await service.ordersNeedingCustomer() });
});
router.post('/orders/:id/customer', managers, validate(attachCustomerSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Customer added to the order',
    data: await service.attachCustomer(req.user, req.params.id, req.body.customerId),
  });
});

export default router;
