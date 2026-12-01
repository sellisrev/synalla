// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

/**
 * `s` without leading characters matching `lead` and trailing ones matching `trail`, in linear time. A regex such as
 * /^x+|y+$/g is quadratic on a long run of y that is not at the end (CodeQL js/polynomial-redos, 1 Dec 2026).
 */
export function trimRuns(s: string, lead: RegExp, trail: RegExp): string {
  let a = 0, b = s.length;
  while (a < b && lead.test(s.charAt(a))) a++;
  while (b > a && trail.test(s.charAt(b - 1))) b--;
  return s.slice(a, b);
}
