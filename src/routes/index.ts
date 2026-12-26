import { Router, type RequestHandler } from 'express';
import { healthRouter } from '../modules/health/health.routes.js';
import { createMeRouter } from '../modules/me/me.routes.js';
import type { MeService } from '../modules/me/me.service.js';
import { createMentorRouter } from '../modules/mentor/mentor.routes.js';
import type { MentorService } from '../modules/mentor/mentor.service.js';
import { createStudentRouter } from '../modules/student/student.routes.js';
import type { StudentService } from '../modules/student/student.service.js';
import { requireRole } from '../middleware/require-role.js';

export interface RouteDeps {
  authenticate: RequestHandler;
  me: MeService;
  student: StudentService;
  mentor: MentorService;
}

/**
 * The route registry: every feature router is mounted here, and only here,
 * so the whole API surface is visible in one file. Order matters:
 * public routes first, then the auth middleware, then role-gated routers.
 */
export function createRoutes({ authenticate, me, student, mentor }: RouteDeps): Router {
  const router = Router();

  // ---- public (no token) ----
  router.use('/health', healthRouter);
  // router.use('/products', productsRouter);              payments step

  // ---- authenticated: everything below needs a valid Supabase token ----
  router.use(authenticate);
  router.use('/me', createMeRouter(me));
  router.use('/student', requireRole('student'), createStudentRouter(student));
  router.use('/mentor', requireRole('mentor'), createMentorRouter(mentor));
  // router.use('/admin', requireRole('admin'), adminRouter);
  // router.use('/payments', requireRole('student'), paymentsRouter);

  return router;
}
