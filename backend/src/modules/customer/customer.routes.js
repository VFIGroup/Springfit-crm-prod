import { Router } from 'express';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo as requestInfo } from '#utils/request.js';
import { idParams } from '#utils/validation.js';
import { CUSTOMER_EDITORS, CUSTOMER_READERS } from './customer.access.js';
import * as importService from './customer-import.service.js';
import * as customerService from './customer.service.js';
import * as v from './customer.validation.js';
import { customerOrders } from './order.service.js';
import * as productService from './product.service.js';
import * as warrantyService from './warranty.service.js';

const readers = requireAnyPermission(...CUSTOMER_READERS);
const editors = requireAnyPermission(...CUSTOMER_EDITORS);
const managers = requirePermission(P.CUSTOMER_MANAGE);

const noStore = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

// ---- /customers -----------------------------------------------------------------------------

export const customerRouter = Router();
customerRouter.use(authenticate, noStore);

customerRouter.get('/', readers, validate(v.listCustomersSchema), async (req, res) => {
  sendSuccess(res, { data: await customerService.listCustomers(req.user, req.query) });
});
customerRouter.get('/lookup', readers, validate(v.lookupSchema), async (req, res) => {
  sendSuccess(res, { data: await customerService.lookupByPhone(req.user, req.query.phone) });
});
customerRouter.post('/', editors, validate(v.createCustomerSchema), async (req, res) => {
  const customer = await customerService.createCustomer(req.user, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Customer added', data: { customer } });
});
customerRouter.get('/imports', managers, async (req, res) => {
  sendSuccess(res, { data: { imports: await importService.recentImports(req.user) } });
});
customerRouter.post('/import', managers, validate(v.importCustomersSchema), async (req, res) => {
  sendSuccess(res, { data: await importService.importCustomers(req.user, req.body, requestInfo(req)) });
});
customerRouter.get('/:id', readers, validate(v.customerIdSchema), async (req, res) => {
  sendSuccess(res, { data: await customerService.getCustomer(req.user, req.params.id) });
});
customerRouter.patch('/:id', editors, validate(v.updateCustomerSchema), async (req, res) => {
  const customer = await customerService.updateCustomer(req.user, req.params.id, req.body, requestInfo(req));
  sendSuccess(res, { message: 'Customer updated', data: { customer } });
});
customerRouter.post('/:id/reveal', readers, validate(v.customerIdSchema), async (req, res) => {
  const contact = await customerService.revealContact(req.user, req.params.id, requestInfo(req));
  sendSuccess(res, { data: { contact } });
});
customerRouter.post('/:id/email-preference', editors, validate(v.emailPreferenceSchema), async (req, res) => {
  const customer = await customerService.setEmailPreference(req.user, req.params.id, req.body.emailUpdates);
  sendSuccess(res, { data: { customer } });
});
customerRouter.get('/:id/orders', readers, validate(v.customerIdSchema), async (req, res) => {
  sendSuccess(res, { data: await customerOrders(req.user, req.params.id) });
});
customerRouter.get('/:id/timeline', readers, validate(v.timelineSchema), async (req, res) => {
  sendSuccess(res, { data: await customerService.customerTimeline(req.user, req.params.id, req.query) });
});
customerRouter.get('/:id/leads', readers, validate(v.customerIdSchema), async (req, res) => {
  sendSuccess(res, { data: await customerService.customerLeads(req.user, req.params.id) });
});

// ---- /products ------------------------------------------------------------------------------

export const productRouter = Router();
productRouter.use(authenticate, noStore);

productRouter.get('/', readers, validate(v.listProductsSchema), async (req, res) => {
  sendSuccess(res, { data: await productService.listProducts(req.user, req.query) });
});
productRouter.get('/:id', readers, validate({ params: idParams('Product id') }), async (req, res) => {
  sendSuccess(res, { data: { product: await productService.getProduct(req.user, req.params.id) } });
});
productRouter.post('/', managers, validate(v.createProductSchema), async (req, res) => {
  const product = await productService.createProduct(req.user, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Product added', data: { product } });
});
productRouter.post('/import', managers, validate(v.importProductsSchema), async (req, res) => {
  sendSuccess(res, { data: await productService.importProducts(req.user, req.body) });
});
productRouter.patch('/:id', managers, validate(v.updateProductSchema), async (req, res) => {
  const product = await productService.updateProduct(req.user, req.params.id, req.body);
  sendSuccess(res, { message: 'Product updated', data: { product } });
});

// ---- /warranties ----------------------------------------------------------------------------

export const warrantyRouter = Router();
warrantyRouter.use(authenticate, noStore);

warrantyRouter.get('/', readers, validate(v.listWarrantiesSchema), async (req, res) => {
  sendSuccess(res, { data: await warrantyService.listWarranties(req.user, req.query) });
});
warrantyRouter.get('/check', readers, validate(v.checkSerialSchema), async (req, res) => {
  const { brand, serial, except } = req.query;
  sendSuccess(res, {
    data: await warrantyService.checkSerial(req.user, { brand, serial, exceptId: except }),
  });
});
warrantyRouter.post('/', editors, validate(v.registerWarrantySchema), async (req, res) => {
  const warranty = await warrantyService.registerWarranty(req.user, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Warranty registered', data: { warranty } });
});
warrantyRouter.get('/:id', readers, validate(v.warrantyIdSchema), async (req, res) => {
  sendSuccess(res, { data: { warranty: await warrantyService.getWarranty(req.user, req.params.id) } });
});
warrantyRouter.patch('/:id', editors, validate(v.updateWarrantySchema), async (req, res) => {
  const warranty = await warrantyService.updateWarranty(req.user, req.params.id, req.body);
  sendSuccess(res, { message: 'Warranty updated', data: { warranty } });
});
warrantyRouter.post(
  '/:id/void',
  requireAnyPermission(P.CUSTOMER_MANAGE, P.SERVICE_MANAGE),
  validate(v.voidWarrantySchema),
  async (req, res) => {
    const warranty = await warrantyService.voidWarranty(req.user, req.params.id, req.body, requestInfo(req));
    sendSuccess(res, { message: 'Warranty made void', data: { warranty } });
  },
);
warrantyRouter.post('/:id/cancel', managers, validate(v.cancelWarrantySchema), async (req, res) => {
  const warranty = await warrantyService.cancelWarranty(req.user, req.params.id, req.body, requestInfo(req));
  sendSuccess(res, { message: 'Warranty cancelled', data: { warranty } });
});
