import { describe, expect, it } from 'vitest';
import { onboardingBody } from './me.schemas.js';

describe('onboardingBody', () => {
  it.each(['2027', '2027-2028'])('accepts cycle %s', (cycle) => {
    expect(onboardingBody.safeParse({ track: 'US', cycle }).success).toBe(true);
  });

  it.each([
    {},
    { track: 'UK', cycle: '2027' },
    { track: 'US', cycle: 2027 },
    { track: 'US', cycle: 'fall 2027' },
    { track: 'US', cycle: '2027\n' },
    { track: 'US', cycle: '0000' },
    { track: 'US', cycle: '2028-2027' },
    { track: 'US', cycle: '2027-2029' },
    { track: 'US', cycle: '2027', cohort_id: '00000000-0000-4000-a000-000000000001' },
  ])('rejects %j', (body) => {
    expect(onboardingBody.safeParse(body).success).toBe(false);
  });
});
