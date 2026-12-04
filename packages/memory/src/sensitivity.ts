// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Which records each agent may read (Serge, 1 Dec 2026, option 3): every agent sees everyday records; records in a
// sensitive category go only to agents the owner lets see that category. Two clicks for most people (a preset per
// agent: everything / everyday only), a grid for those who want detail (e.g. this agent sees family and health, not
// money). Nothing is asked at install: defaults below; the first-run page and `synalla-memory access` change them.
//
// Categories follow the special categories of GDPR art. 9 plus money and family. A record (a passage, a fact, a need)
// is put in a category when its text matches that category's words (English, German, French). The lists lean towards
// catching too much rather than too little: a missed health record shown to the wrong agent is worse than an
// everyday record held back. Measured on the life-session people (benchmark/sensitivity).

export const CATEGORIES = ['health', 'money', 'family', 'intimate', 'beliefs', 'legal'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_NAMES: Record<Category, string> = {
  health: 'Health', money: 'Money', family: 'Family', intimate: 'Love and intimate life', beliefs: 'Religion, politics, unions', legal: 'Legal matters',
};

const W = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, 'iu');
const RULES: Record<Category, RegExp> = {
  health: W('Dr\.?|Doktor|docteure?|doctors?|physicians?|GPs?|hospitals?|clinics?|diagnos(?:is|ed|e)|symptoms?|medication|medicines?|meds|prescriptions?|pills?|therap(?:y|ist|ies)|surgery|surgeon'
    + '|cardiologist|dermatologist|psychiatrist|psychologist|dentist|pregnan(?:t|cy)|diabet(?:es|ic)|cancer|tumou?r|chemo|blood (?:pressure|test|sugar)|MRI|x-ray|scan results?'
    + '|check-?up|appointment with (?:dr|doctor)|mental health|depress(?:ion|ed)|anxiety|panic attacks?|ADHD|autis(?:m|tic)|insulin|allerg(?:y|ies|ic)|vaccin\\w*|physio\\w*|sick (?:leave|note)'
    + '|illness|disease|injur(?:y|ies|ed)|fracture|migraines?|asthma|IVF|miscarriage|rehab|addiction|pharmacy'
    + '|Arzt|Ärztin|Ärzte|Hausarzt|Krankenhaus|Klinik|Diagnose|Medikament\\w*|Rezept|Therapie|Krankheit|krank|Schwangerschaft|schwanger|Krankenstand|Gesundheit\\w*|Zahnarzt|Apotheke'
    + '|médico|médica|farmacia|dentista|fisioterapeuta|cita médica|enfermedad|hospital|médecin|hôpital|clinique|diagnostic|médicament\\w*|ordonnance|traitement|maladie|malade|enceinte|grossesse|santé|dentiste|pharmacie|arrêt maladie'),
  money: W('salary|salaries|payslips?|wages?|pay rise|raise of|bank(?: account)?|IBAN|BIC|account balance|balance of|loans?|mortgage|debts?|overdraft|credit card|debit card'
    + '|taxes|tax return|tax office|invoices?|savings|invest(?:ment|ing)s?|stocks?|shares in|pension|retirement fund|budget|insurance premium|premium|bills?|paid|payment|transfer(?:red)?'
    + '|Mastercard|Visa (?:card|Classic|Gold|Debit|Platinum)|Amex|PayPal|rent|refund|income|net worth|insurance|insurer|banking|broker|accountant|tax|crypto|bitcoin|euros?|EUR|USD|GBP|CHF|ZAR|INR|[€$£]\\s?\\d|\\d\\s?[€$£]|⟦IBAN \\d+⟧|⟦card number \\d+⟧|⟦account number \\d+⟧'
    + '|Gehalt|Lohn|Konto|Kredit|Schulden|Steuer\\w*|Rechnung|Ersparnisse|Miete|Überweisung|Zahlung|Versicherung'
    + '|salaire|banque|compte bancaire|prêt|dette|impôts?|facture|épargne|loyer|virement|paiement|assurance'),
  family: W('wife|husband|spouse|partner|son|sons|daughters?|child|children|kids?|baby|babies|toddler|twins?|mother|father|mum|mom|mummy|mommy|dad|daddy|parents?'
    + '|brothers?|sisters?|siblings?|grand(?:mother|father|ma|pa|parents?|son|daughter|children|kids)|aunt|uncle|cousins?|nephew|niece|in-laws?|family|families'
    + '|stepson|stepdaughter|godchild|custody|nursery|crèche|daycare|babysitter|kindergarten|school|schools|colegio|instituto|Schule|Kita|école|collège|lycée|teacher|tutor|homework|birthday|Geburtstag|anniversaire|cumpleaños|hijos?|hijas?|madre|padre|marido|esposa|abuela|abuelo|nieto|nieta|Enkelin|Enkel'
    + '|Ehefrau|Ehemann|Sohn|Söhne|Tochter|Töchter|Kinder|Kind|Mutter|Vater|Mama|Papa|Eltern|Bruder|Schwester|Oma|Opa|Großeltern|Tante|Onkel|Familie|Enkel\\w*'
    + '|épouse|époux|mari|fils|fille|filles|enfants?|bébé|mère|père|maman|papa|parents|frère|sœur|soeur|grand-mère|grand-père|tante|oncle|famille|petits-enfants'),
  intimate: W('dating|date with|boyfriend|girlfriend|crush|breakup|broke up|divorc(?:e|ed|ing)|separat(?:ed|ion) from|affair|sex|sexual\\w*|gay|lesbian|bisexual|queer|LGBT\\w*|transgender|trans woman|trans man'
    + '|coming out|came out|intimacy|libido|contracepti\\w*|STI|HIV'
    + '|Freund(?:in)? (?:verlassen|getrennt)|Scheidung|geschieden|Affäre|Sexualität|schwul|lesbisch'
    + '|petit ami|petite amie|rupture|divorce|liaison|sexualité|homosexuel\\w*'),
  beliefs: W('church|mosque|synagogue|temple|prayer|pray(?:ing|ed)?|religio\\w*|faith|bible|quran|koran|torah|ramadan|atheis\\w*|vot(?:e|ed|ing) for|elections?|political party|politics|trade union|union member'
    + '|Kirche|Moschee|Synagoge|Gebet|Religion|Glaube|Wahl(?:en)?|Partei|Gewerkschaft'
    + '|église|mosquée|synagogue|prière|religion|foi|élections?|parti politique|syndicat'),
  legal: W('lawyers?|attorneys?|solicitor|court|lawsuit|sued|suing|police|arrest(?:ed)?|criminal|convict(?:ed|ion)|prosecut\\w*|custody battle|restraining order|visa|residence permit|asylum|immigration status'
    + '|Anwalt|Anwältin|Gericht|Klage|Polizei|Verhaftung|Strafe|Aufenthaltstitel|Asyl'
    + '|avocat|tribunal|procès|plainte|police|arrestation|titre de séjour|asile'),
};

/** The sensitive categories a text falls into (none = an everyday record). `family`: the owner's relatives' names. */
export function categoriesOf(text: string, family?: RegExp | null): Category[] {
  const t = String(text ?? '').replace(/_/g, ' ');
  return CATEGORIES.filter(c => RULES[c].test(t) || (c === 'family' && !!family && family.test(t)));
}

// A child is often named without a family word ("Carmen's school is Colegio San José"). The owner's own facts say who
// is a relative (child_of, sister, family_member...) or goes to school; a mention of one of them is a family record.
const KIN = /child|son|daughter|parent|mother|father|mum|mom|dad|spouse|wife|husband|partner|sibling|brother|sister|grand|aunt|uncle|cousin|nephew|niece|family|kid|baby|relation/i;
const SCHOOLING = /school|kindergarten|nursery|daycare|tutor|teacher|homework|class_teacher/i;
const NOT_A_NAME = new Set(['the', 'and', 'kids', 'children', 'family', 'unnamed', 'sister', 'brother', 'his', 'her', 'their', 'my', 'our', 'two', 'three', 'none', 'unknown']);
/** A matcher for the first names of the owner's relatives, from the owner's facts (null when none are known). */
export function familyNames(facts: readonly { subject: string; predicate: string; object: string }[], owner = ''): RegExp | null {
  const names = new Set<string>(), mine = new Set(owner.toLowerCase().split(/\s+/).filter(Boolean));
  const add = (s: string) => {
    for (const w of s.split(/[^\p{L}'-]+/u)) if (/^\p{Lu}\p{Ll}{2,}$/u.test(w) && !NOT_A_NAME.has(w.toLowerCase()) && !mine.has(w.toLowerCase())) names.add(w);
  };
  // the owner is the subject of most kin facts: the name that appears most as subject is skipped as a relative
  const bySubject = new Map<string, number>();
  for (const f of facts) bySubject.set(f.subject, (bySubject.get(f.subject) ?? 0) + 1);
  const top = [...bySubject.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  for (const w of top.toLowerCase().split(/\s+/)) mine.add(w);
  for (const f of facts) {
    if (KIN.test(f.predicate)) { add(f.object); if (f.subject !== top) add(f.subject); }
    else if (SCHOOLING.test(f.predicate) && f.subject !== top) add(f.subject);
  }
  return names.size ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...names].join('|')})(?![\\p{L}\\p{N}])`, 'u') : null;
}

export type Preset = 'all' | 'everyday' | 'custom';
export interface AgentAccess { preset: Preset; allow?: Category[] }

/** Agents only the owner talks to see everything by default; agents that may face public chat channels, and agents set up by hand, see everyday records only. */
export const TRUSTED_BY_DEFAULT: readonly string[] = ['claude-code', 'claude-desktop', 'codex', 'opencode', 'pi'];
export function defaultAccess(agentId: string | undefined): AgentAccess {
  return agentId && TRUSTED_BY_DEFAULT.includes(agentId) ? { preset: 'all' } : { preset: 'everyday' };
}

/** The categories an agent may NOT read, from the owner's setting for it (or the default). */
export function blockedFor(access: AgentAccess): Set<Category> {
  if (access.preset === 'all') return new Set();
  const allow = new Set(access.preset === 'custom' ? (access.allow ?? []).filter(c => (CATEGORIES as readonly string[]).includes(c)) : []);
  return new Set(CATEGORIES.filter(c => !allow.has(c)));
}

/** Whether a text may go to an agent with these blocked categories. */
export function allowed(text: string, blocked: ReadonlySet<string>, family?: RegExp | null): boolean {
  return blocked.size === 0 || !categoriesOf(text, family).some(c => blocked.has(c));
}
