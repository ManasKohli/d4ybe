import { Router, type Request } from 'express';
import { AppError } from '../../errors/app-error.js';
import { validate } from '../../middleware/validate.js';
import {
  cancelBody,
  creditBody,
  enrollmentBody,
  idParams,
  inviteBody,
  mentorPatchBody,
  reassignBody,
  studentPatchBody,
  type CancelBody,
  type CreditBody,
  type EnrollmentBody,
  type IdParams,
  type InviteBody,
  type MentorPatchBody,
  type ReassignBody,
  type StudentPatchBody,
} from './admin.schemas.js';
import type { AdminService } from './admin.service.js';

function adminId(req: Request): string {
  if (!req.user) throw AppError.unauthorized();
  return req.user.id;
}

/** Mounted behind requireRole('admin') in src/routes/index.ts. Every change writes an audit_log row. */
export function createAdminRouter(admin: AdminService): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/overview', async (_req, res) => {
    res.json(await admin.getOverview());
  });

  router.get('/students', async (_req, res) => {
    res.json(await admin.getStudents());
  });

  router.patch('/students/:id', validate({ params: idParams, body: studentPatchBody }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.json(await admin.updateStudent(adminId(req), id, req.body as StudentPatchBody));
  });

  router.get('/mentors', async (_req, res) => {
    res.json(await admin.getMentors());
  });

  router.post('/mentors/invite', validate({ body: inviteBody }), async (req, res) => {
    res.status(201).json(await admin.invite(adminId(req), req.body as InviteBody));
  });

  router.patch('/mentors/:id', validate({ params: idParams, body: mentorPatchBody }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.json(await admin.updateMentor(adminId(req), id, req.body as MentorPatchBody));
  });

  router.get('/reviews', async (_req, res) => {
    res.json(await admin.getReviews());
  });

  router.post('/reviews/:id/reassign', validate({ params: idParams, body: reassignBody }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.json(await admin.reassign(adminId(req), id, req.body as ReassignBody));
  });

  router.post('/reviews/:id/cancel', validate({ params: idParams, body: cancelBody }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.json(await admin.cancel(adminId(req), id, req.body as CancelBody));
  });

  router.post('/enrollments', validate({ body: enrollmentBody }), async (req, res) => {
    res.status(201).json(await admin.grantEnrollment(adminId(req), req.body as EnrollmentBody));
  });

  router.post('/credits', validate({ body: creditBody }), async (req, res) => {
    res.status(201).json(await admin.adjustCredits(adminId(req), req.body as CreditBody));
  });

  return router;
}
