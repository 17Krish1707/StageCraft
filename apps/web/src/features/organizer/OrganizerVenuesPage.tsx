import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, Building2, Plus, RefreshCw } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import { formatEventDate } from '../../lib/format';
import type { OrganizerVenueListItemDto } from '../../types/organizer';
import { createOrganizerVenueApi, fetchOrganizerVenuesApi } from './organizerApi';
import { OrganizerLayout } from './OrganizerLayout';
import { validateCreateVenueForm } from './organizerUtils';

export function OrganizerVenuesPage() {
  const [venues, setVenues] = useState<OrganizerVenueListItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setErrorMessage(null);

    fetchOrganizerVenuesApi(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setVenues(res.venues);
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setErrorMessage(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load venues right now.',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [reloadKey]);

  const handleCreateVenue = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;

    setFormError(null);
    setSuccessMessage(null);

    const validationError = validateCreateVenueForm({ name, city, address });
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setSubmitting(true);
    try {
      const res = await createOrganizerVenueApi({
        name: name.trim(),
        city: city.trim(),
        address: address.trim(),
      });
      setName('');
      setCity('');
      setAddress('');
      setShowCreateForm(false);
      setSuccessMessage(`Venue "${res.venue.name}" created. Open its builder to generate seats.`);
      setReloadKey((k) => k + 1);
    } catch (err: unknown) {
      setFormError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to create venue right now.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <OrganizerLayout
      title="Venues"
      subtitle="Manage performance spaces and open the seat-map builder to configure physical seating."
      actions={
        <Button
          variant={showCreateForm ? 'secondary' : 'primary'}
          size="sm"
          onClick={() => {
            setFormError(null);
            setShowCreateForm((v) => !v);
          }}
        >
          <Plus className="w-4 h-4" />
          <span>{showCreateForm ? 'Close Form' : 'New Venue'}</span>
        </Button>
      }
    >
      <div className="space-y-6">
        {successMessage && (
          <div
            role="status"
            className="border border-[var(--sc-border-strong)] bg-[var(--sc-bg-subtle)] px-4 py-3 text-sm text-[var(--sc-ink-primary)]"
          >
            {successMessage}
          </div>
        )}

        {showCreateForm && (
          <form
            onSubmit={(e) => void handleCreateVenue(e)}
            noValidate
            className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-5"
          >
            <div className="border-b border-[var(--sc-border-hairline)] pb-3">
              <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
                Create Venue
              </h2>
              <p className="text-xs text-[var(--sc-ink-secondary)] mt-1">
                Physical seats can be generated immediately after creating the venue.
              </p>
            </div>

            {formError && (
              <div
                role="alert"
                className="border border-[var(--sc-accent)] bg-[var(--sc-accent-soft)] px-3.5 py-2.5 text-sm text-[var(--sc-ink-primary)] flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="venue-name"
                  className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                >
                  Venue Name
                </label>
                <input
                  id="venue-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={submitting}
                  placeholder="Ranga Shankara"
                  className="w-full px-3.5 py-2 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)] text-[var(--sc-ink-primary)] focus:outline-none focus:border-[var(--sc-ink-primary)]"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="venue-city"
                  className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                >
                  City
                </label>
                <input
                  id="venue-city"
                  type="text"
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  disabled={submitting}
                  placeholder="Bengaluru"
                  className="w-full px-3.5 py-2 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)] text-[var(--sc-ink-primary)] focus:outline-none focus:border-[var(--sc-ink-primary)]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="venue-address"
                className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
              >
                Address
              </label>
              <input
                id="venue-address"
                type="text"
                required
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                disabled={submitting}
                placeholder="36/2, 8th Cross, JP Nagar, Bengaluru"
                className="w-full px-3.5 py-2 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)] text-[var(--sc-ink-primary)] focus:outline-none focus:border-[var(--sc-ink-primary)]"
              />
            </div>

            <div className="flex items-center gap-3">
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? 'Creating…' : 'Create Venue'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={submitting}
                onClick={() => setShowCreateForm(false)}
              >
                Cancel
              </Button>
            </div>
          </form>
        )}

        {loading ? (
          <div className="space-y-3" aria-label="Loading venues">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-24 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse"
              />
            ))}
          </div>
        ) : errorMessage ? (
          <div
            role="alert"
            className="border border-[var(--sc-accent)] bg-[var(--sc-bg-paper)] p-10 text-center max-w-xl mx-auto space-y-4"
          >
            <AlertCircle className="w-7 h-7 text-[var(--sc-accent)] mx-auto" />
            <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
              Could not load venues
            </p>
            <p className="text-sm text-[var(--sc-ink-secondary)]">{errorMessage}</p>
            <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
              <RefreshCw className="w-4 h-4" /> Retry
            </Button>
          </div>
        ) : venues.length === 0 ? (
          <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-12 text-center max-w-xl mx-auto space-y-3">
            <Building2 className="w-8 h-8 text-[var(--sc-ink-muted)] mx-auto" strokeWidth={1.5} />
            <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
              No venues yet
            </h2>
            <p className="text-sm text-[var(--sc-ink-secondary)]">
              Create your first venue to generate seats and host events.
            </p>
            <Button variant="primary" size="sm" onClick={() => setShowCreateForm(true)}>
              <Plus className="w-4 h-4" /> New Venue
            </Button>
          </div>
        ) : (
          <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="border-b border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                <tr>
                  <th className="px-5 py-3 font-medium">Venue</th>
                  <th className="px-5 py-3 font-medium">Location</th>
                  <th className="px-5 py-3 font-medium text-right">Seats</th>
                  <th className="px-5 py-3 font-medium text-right">Events</th>
                  <th className="px-5 py-3 font-medium text-right">Created</th>
                  <th className="px-5 py-3 font-medium text-right">Builder</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--sc-border-hairline)]">
                {venues.map((venue) => (
                  <tr key={venue.id} className="hover:bg-[var(--sc-bg-canvas)]/50">
                    <td className="px-5 py-4 font-medium text-[var(--sc-ink-primary)]">
                      {venue.name}
                    </td>
                    <td className="px-5 py-4 text-[var(--sc-ink-secondary)]">
                      <p>{venue.city}</p>
                      <p className="text-xs text-[var(--sc-ink-muted)]">{venue.address}</p>
                    </td>
                    <td className="px-5 py-4 text-right font-mono tabular-nums">
                      {venue.seatCount}
                    </td>
                    <td className="px-5 py-4 text-right font-mono tabular-nums">
                      {venue.eventCount}
                    </td>
                    <td className="px-5 py-4 text-right font-mono text-xs text-[var(--sc-ink-secondary)] whitespace-nowrap">
                      {formatEventDate(venue.createdAt)}
                    </td>
                    <td className="px-5 py-4 text-right">
                      <Link to={`/organizer/venues/${venue.id}/builder`}>
                        <Button variant="secondary" size="sm">
                          <span>{venue.seatCount === 0 ? 'Build Seats' : 'View Layout'}</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </Button>
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </OrganizerLayout>
  );
}
