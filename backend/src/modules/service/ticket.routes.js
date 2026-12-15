import { Router } from 'express';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { TICKET_WORKERS } from './ticket.access.js';
import * as visits from './ticket-visit.service.js';
import * as tickets from './ticket.service.js';
import * as v from './ticket.validation.js';

const workers = requireAnyPermission(...TICKET_WORKERS);

export const ticketRouter = Router();
ticketRouter.use(authenticate, workers, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

ticketRouter.get('/', validate(v.listTicketsSchema), async (req, res) => {
  sendSuccess(res, { data: await tickets.listTickets(req.user, req.query) });
});
ticketRouter.post('/', validate(v.createTicketSchema), async (req, res) => {
  sendSuccess(res, {
    statusCode: 201,
    message: 'Ticket logged',
    data: await tickets.createTicket(req.user, req.body),
  });
});
ticketRouter.get('/:id', validate(v.ticketIdSchema), async (req, res) => {
  sendSuccess(res, { data: await tickets.getTicket(req.user, req.params.id) });
});
ticketRouter.patch('/:id', validate(v.updateTicketSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Ticket updated',
    data: await tickets.updateTicket(req.user, req.params.id, req.body),
  });
});
ticketRouter.post('/:id/take', validate(v.ticketIdSchema), async (req, res) => {
  sendSuccess(res, { message: 'Ticket is yours', data: await tickets.takeTicket(req.user, req.params.id) });
});
ticketRouter.post('/:id/assign', validate(v.assignTicketSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Ticket assigned',
    data: await tickets.assignTicket(req.user, req.params.id, req.body),
  });
});
// Inspection visit: a field executive goes to the customer (service managers).
ticketRouter.post('/:id/visit', validate(v.sendForVisitSchema), async (req, res) => {
  sendSuccess(res, {
    statusCode: 201,
    message: 'Visit planned',
    data: await visits.sendTicketForVisit(req.user, req.params.id, req.body),
  });
});
ticketRouter.patch('/:id/visit', validate(v.changeVisitSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Visit moved',
    data: await visits.changeTicketVisit(req.user, req.params.id, req.body),
  });
});
ticketRouter.post('/:id/visit/cancel', validate(v.cancelVisitSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Visit cancelled',
    data: await visits.cancelTicketVisit(req.user, req.params.id, req.body),
  });
});
ticketRouter.post('/:id/notes', validate(v.noteSchema), async (req, res) => {
  sendSuccess(res, { message: 'Saved', data: await tickets.addNote(req.user, req.params.id, req.body) });
});
ticketRouter.post('/:id/wait', validate(v.waitSchema), async (req, res) => {
  sendSuccess(res, { message: 'On hold', data: await tickets.waitTicket(req.user, req.params.id, req.body) });
});
ticketRouter.post('/:id/resume', validate(v.resumeSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Back in progress',
    data: await tickets.resumeTicket(req.user, req.params.id, req.body),
  });
});
ticketRouter.post('/:id/close', validate(v.closeSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Ticket closed',
    data: await tickets.closeTicket(req.user, req.params.id, req.body),
  });
});
ticketRouter.post('/:id/reopen', validate(v.reopenSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Ticket reopened',
    data: await tickets.reopenTicket(req.user, req.params.id, req.body),
  });
});
ticketRouter.post('/:id/attachments', validate(v.attachmentsSchema), async (req, res) => {
  sendSuccess(res, {
    message: 'Files added',
    data: await tickets.addAttachments(req.user, req.params.id, req.body),
  });
});
