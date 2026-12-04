# TODOS

What's left in the backend, in build order. Each step is one branch and one PR. The full checklist for every step is in [`docs/pilot-tracker.md`](docs/pilot-tracker.md); tick items there, and tick the step here when its PR is ready.

## Ready to build

- [x] **2A · Onboarding and progress:** `POST /me/onboarding`, `POST /student/progress` (#6)
- [x] **2B · Student pages:** assignments, sessions, schools and feedback, with status labels worked out by the API (#7)
- [x] **2C · Student home:** `GET /student/home`, and a script with the pilot cohort and its assignments (#7)
- [ ] **Pilot data:** apply the new migration and run `supabase/pilot-data.sql` on the hosted project, then add cohort dates, due dates, live sessions and checked school requirements in Studio
- [ ] **4 · Submissions and reviews:** assignment uploads, review credits, mentor dashboard, reviews and volunteer hours
- [ ] **5 · Admin:** students, mentors, invites, seats, review credits and the audit log
- [ ] **Cross-cutting:**
  - [ ] Rate limits and database timeouts (before launch, and before payments)
  - [ ] API contract (`openapi.json`) for the frontend
  - [ ] Full security review, QA pass and a backup restore test
  - [ ] Frontend (`d4yfe`): Node 20 → 24 in `.nvmrc`, CI, the README and Vercel. Node 20 is out of support.

## Waiting on the founders

- [ ] **Content (tracker step 2b, not the 2B above):** lessons and materials. Needs the video host, who manages content, and whether there are free previews.
- [ ] **3 · Payments:** Stripe checkout. Needs prices, the refund policy, and invite-only or open sign-up.
- [ ] **Email and production database:** needs the sender domain and approval for Supabase Pro (about $25/month).
- [ ] **6 · Deploy to Google Cloud:** last. Needs an owner for the Google Cloud account.

## Small checks

- [ ] Confirm the password policy was saved in the Supabase dashboard (10+ characters, letters and digits).
- [ ] Students can change their track or cycle after they get a seat, and the mentor isn't told. Fine for the pilot; revisit when building mentor reviews (step 4).
