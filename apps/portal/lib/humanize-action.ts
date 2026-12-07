/** Short forms and internal words spelled the way people read them. */
const WORDS: [RegExp, string][] = [
  [/\bjob card\b/g, 'Job Card'],
  [/\bvehicle service\b/g, 'Vehicle Service'],
  [/\bqc\b/g, 'quality check'],
  [/\bepr\b/g, 'Purchase Request'],
  [/\bprs\b/g, 'parts request'],
  [/\bmd\b/g, 'MD'],
  [/\bhod\b/g, 'HOD'],
  [/\bsap\b/g, 'SAP'],
  [/\bpdi\b/g, 'PDI'],
  [/\bml\b/g, 'ML'],
  [/\bqa\b/g, 'QA'],
  [/\bsla\b/g, 'SLA'],
  [/\bgrn\b/g, 'GRN'],
  [/\bvin\b/g, 'VIN'],
  [/\bids\b/g, 'IDs'],
  [/\bid\b/g, 'ID'],
  [/\bwhatsapp\b/g, 'WhatsApp'],
  [/\benyo\b/g, 'Enyo'],
  [/\bcutover\b/g, 'cut-over'],
];

/** Turn an internal audit code ("part.warranty_policy_set") into readable
 * words ("Part warranty policy set") — the fallback whenever a screen has
 * no hand-written label, so no dots or underscores ever reach users, and
 * short forms read as words ("job_card.sent_to_qc" → "Job Card sent to
 * quality check"). */
export function humanizeAction(action: string): string {
  let words = action.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  for (const [re, to] of WORDS) words = words.replace(re, to);
  return words.charAt(0).toUpperCase() + words.slice(1);
}
