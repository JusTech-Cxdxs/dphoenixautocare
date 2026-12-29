/**
 * How a person reads in a staff picker: their name, then their job title or
 * trade and department, then their staff ID — "Ada Obi (Auto electrician,
 * Workshop) · DPA-0012". The picker's search reads the same text, so a person
 * is found by name, trade or staff ID.
 */
export function staffOptionLabel(s: { fullName: string; jobTitle?: string | null; department?: string | null; employeeId?: string | null }): string {
  const about = [s.jobTitle, s.department].map((x) => x?.trim()).filter(Boolean).join(', ');
  return `${s.fullName}${about ? ` (${about})` : ''}${s.employeeId ? ` · ${s.employeeId}` : ''}`;
}
