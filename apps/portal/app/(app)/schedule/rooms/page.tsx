import { layoutGuardAny } from '@/lib/authz/layout-guard';
import { listRooms, getSchedulingAccess } from '@/lib/actions/scheduling';
import { saveRoomFormAction, roomActiveFormAction } from '@/lib/actions/scheduling-form-handlers';
import { ScheduleNav } from '@/components/ScheduleNav';
import { SecurityTable } from '@/components/SecurityTable';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { SubmitButton } from '@/components/SubmitButton';
import { PageHeader, RevealPanel } from '@/components/ui';

export default async function RoomsPage({ searchParams }: { searchParams: Promise<{ status?: string; error?: string; edit?: string }> }) {
  // Calendars are for people who keep one (an appointment itself stays open to the people in it).
  const refused = await layoutGuardAny(['schedule.view', 'schedule.manage'], '/schedule');
  if (refused) return refused;
  const { status, error, edit } = await searchParams;
  const [rooms, access] = await Promise.all([listRooms(true), getSchedulingAccess()]);
  const editing = rooms.find((r) => r.id === edit) ?? null;
  const input = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2.5 text-sm text-[var(--ejo-text)]';
  const label = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
  return (
    <div className="p-4 sm:p-8">
      <PageHeader
        icon="room"
        title="Meeting rooms"
        description={<>A room can never be double-booked — the calendar refuses a clash.</>}
      />
      <ScheduleNav active="/schedule/rooms" />
      {status === 'room_saved' ? <div className="mb-6 max-w-2xl"><FormFeedbackBanner kind="success" message="Room saved." /></div> : null}
      {error ? <div className="mb-6 max-w-2xl"><FormFeedbackBanner kind="error" message={error} /></div> : null}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <SecurityTable headers={['Room', 'Where', 'Seats', 'Status', '']} widths={['28%', '28%', '12%', '14%', '18%']} empty={rooms.length ? null : 'No meeting rooms yet.'}>
          {rooms.map((r) => (
            <tr key={r.id}>
              <td className="font-medium">{r.name}</td>
              <td className="text-xs">{r.location ?? '—'}</td>
              <td className="text-xs">{r.capacity ?? '—'}</td>
              <td className="text-xs">{r.isActive ? 'Open' : 'Closed'}</td>
              <td>
                {access.isAdmin ? (
                  <span className="flex flex-wrap gap-2 text-xs">
                    <a href={`/schedule/rooms?edit=${r.id}`} className="text-[var(--ejo-primary)] hover:underline">Edit</a>
                    <form action={roomActiveFormAction}><FormPendingOverlay /><input type="hidden" name="roomId" value={r.id} /><input type="hidden" name="active" value={r.isActive ? 'no' : 'yes'} /><SubmitButton label={r.isActive ? 'Close' : 'Reopen'} pendingLabel="…" className="text-xs text-[var(--ejo-primary)] hover:underline" /></form>
                  </span>
                ) : null}
              </td>
            </tr>
          ))}
        </SecurityTable>
        {access.isAdmin ? (
          <RevealPanel label={editing ? `Edit ${editing.name}` : 'Add a room'} icon={editing ? 'settings' : 'plus'} open={Boolean(editing || error)}>
          <form action={saveRoomFormAction} className="space-y-3">
            <FormPendingOverlay />
            {editing ? <input type="hidden" name="roomId" value={editing.id} /> : null}
            <div><label htmlFor="schedule-rooms-name" className={label}>Name</label><input id="schedule-rooms-name" name="name" required defaultValue={editing?.name ?? ''} placeholder="e.g. Boardroom" className={input} /></div>
            <div><label htmlFor="schedule-rooms-location" className={label}>Where (optional)</label><input id="schedule-rooms-location" name="location" defaultValue={editing?.location ?? ''} placeholder="e.g. Admin block, 1st floor" className={input} /></div>
            <div><label htmlFor="schedule-rooms-capacity" className={label}>Seats (optional)</label><input id="schedule-rooms-capacity" name="capacity" type="number" min={1} defaultValue={editing?.capacity ?? ''} className={input} /></div>
            <SubmitButton label={editing ? 'Save room' : 'Add room'} pendingLabel="Saving…" className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2.5 text-sm font-medium text-white hover:opacity-90" />
          </form>
          </RevealPanel>
        ) : null}
      </div>
    </div>
  );
}
