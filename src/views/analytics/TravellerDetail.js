import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  CAlert,
  CBadge,
  CButton,
  CCard,
  CCardBody,
  CCardHeader,
  CCol,
  CForm,
  CFormInput,
  CFormLabel,
  CImage,
  CPagination,
  CPaginationItem,
  CProgress,
  CRow,
  CSpinner,
  CTable,
  CTableBody,
  CTableDataCell,
  CTableHead,
  CTableHeaderCell,
  CTableRow,
} from '@coreui/react';
import CIcon from '@coreui/icons-react';
import { cilUser } from '@coreui/icons';
import PropTypes from 'prop-types';
import AlertModal from 'src/components/AlertModal';
import { parseApiMessage } from 'src/utils/apiMessages';
import { awsUrl } from 'src/services/endpoints';
import {
  fetchAiLogs,
  fetchCredits,
  fetchFavourites,
  fetchInterests,
  fetchLogins,
  fetchTimeline,
  searchTravellers,
} from 'src/services/travellerService';

/**
 * One traveller, everything we know.
 *
 * Answers: a traveller emailed me, and I need to see what they actually did.
 *
 * The other analytics screens are global — every login, every activity row,
 * the top sites. That is the right shape for "how is the product doing" and
 * the wrong one for "what happened to this person". Their activity,
 * interests, favourites, logins, trip plans and credit balance were each
 * reachable only as a slice of a global list, or not at all: userTimeline,
 * userInterests and favouriteActivity take a `user_id` and had no UI here.
 *
 * Sections load together but fail apart: one endpoint failing should cost this
 * page one card, not the five that answered.
 */

const platformColor = (p) => {
  if (p === 'mobile') return 'success';
  if (p === 'web') return 'info';
  if (p === 'admin') return 'secondary';
  return 'light';
};

const statusColor = (s) => {
  if (s === 'success') return 'success';
  if (s === 'cached') return 'info';
  if (s === 'failed') return 'danger';
  return 'secondary';
};

const formatDate = (s) => {
  if (!s) return '—';
  return new Date(s).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' });
};

const formatDay = (s) => {
  if (!s) return '—';
  return new Date(s).toLocaleDateString('en-IN', { dateStyle: 'medium' });
};

/**
 * A Laravel paginator, read safely.
 *
 * The trap is that `payload.data` is the ROW ARRAY, not a nested payload, so
 * reaching for `payload.data.total` or `.last_page` gets undefined and the
 * page silently reports one page of rows as the whole history. Rows, total
 * and last page are therefore taken from the same object, once.
 *
 * Handles a bare array (userInterests) and a double-wrapped payload too,
 * since these six endpoints do not agree on depth.
 */
const pageOf = (payload) => {
  const empty = { rows: [], total: 0, lastPage: 1 };
  if (!payload) return empty;
  if (Array.isArray(payload)) return { rows: payload, total: payload.length, lastPage: 1 };
  if (Array.isArray(payload.data)) {
    return {
      rows: payload.data,
      total: payload.total ?? payload.data.length,
      lastPage: payload.last_page ?? 1,
    };
  }
  if (payload.data) return pageOf(payload.data);
  return empty;
};

/** Says what is missing and why, instead of rendering an empty card. */
const SectionNote = ({ loading, error, empty, children }) => {
  if (loading) {
    return (
      <div className="text-center py-4">
        <CSpinner size="sm" color="primary" />
      </div>
    );
  }
  if (error) {
    return <div className="text-danger small py-3">{error}</div>;
  }
  if (empty) {
    return <div className="text-body-secondary small py-3">{children}</div>;
  }
  return null;
};

SectionNote.propTypes = {
  loading: PropTypes.bool,
  error: PropTypes.string,
  empty: PropTypes.bool,
  children: PropTypes.node,
};

/**
 * These two lists are context beside the timeline, not the subject of the
 * page, so they show one page and say how much they are not showing rather
 * than adding a third paginator to scroll past.
 */
const ShowingNote = ({ shown, total }) => {
  if (!total || total <= shown) return null;
  return (
    <div className="px-3 py-2 small text-body-secondary border-top">
      Showing the latest {shown} of {Number(total).toLocaleString()}. Narrow the dates to see
      further back.
    </div>
  );
};

ShowingNote.propTypes = {
  shown: PropTypes.number,
  total: PropTypes.number,
};

const TravellerDetail = () => {
  const { userId } = useParams();
  const navigate = useNavigate();

  const [term, setTerm] = useState('');
  const [candidates, setCandidates] = useState(null);
  const [searching, setSearching] = useState(false);
  const [alert, setAlert] = useState(null);

  const [range, setRange] = useState({ date_from: '', date_to: '' });
  const [applied, setApplied] = useState({ date_from: '', date_to: '' });

  const [user, setUser] = useState(null);
  const [page, setPage] = useState(1);
  const [sections, setSections] = useState({});
  const [loading, setLoading] = useState(false);

  const current = userId ? Number(userId) : null;

  /**
   * One pass over every endpoint, `allSettled` rather than `all` so that one
   * refusal does not blank the five answers beside it. Each section carries
   * its own error and says so in its own card.
   */
  const load = useCallback(async (id, activeRange, timelinePage) => {
    setLoading(true);
    const calls = {
      timeline: fetchTimeline(id, activeRange, timelinePage),
      interests: fetchInterests(id, activeRange),
      favourites: fetchFavourites(id, activeRange),
      logins: fetchLogins(id, activeRange),
      credits: fetchCredits(id),
      ai: fetchAiLogs(id, activeRange),
    };

    const keys = Object.keys(calls);
    const settled = await Promise.allSettled(Object.values(calls));
    const next = {};

    keys.forEach((key, i) => {
      const result = settled[i];
      if (result.status === 'rejected') {
        next[key] = { error: result.reason?.message || 'Could not load this.' };
        return;
      }
      if (!result.value?.success) {
        next[key] = { error: parseApiMessage(result.value?.message) };
        return;
      }
      next[key] = { data: result.value.data };
    });

    setSections(next);

    // The timeline is the only call that returns the account itself.
    const who = next.timeline?.data?.user;
    if (who) {
      setUser(who);
    } else if (next.timeline?.error) {
      setAlert({ type: 'danger', message: next.timeline.error });
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    if (current) load(current, applied, page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, page, applied]);

  const open = (id) => {
    setCandidates(null);
    setTerm('');
    setPage(1);
    navigate(`/travellers/${id}`);
  };

  const search = async (e) => {
    e.preventDefault();
    const value = term.trim();
    if (!value) return;

    // A bare number is an id. Anything else is an identity to match exactly.
    if (/^\d+$/.test(value)) {
      open(value);
      return;
    }

    setSearching(true);
    setCandidates(null);
    try {
      const res = await searchTravellers(value);
      if (!res.success) {
        setAlert({ type: 'danger', message: parseApiMessage(res.message) });
        return;
      }
      const found = pageOf(res.data).rows;
      if (found.length === 1) {
        open(found[0].id);
        return;
      }
      setCandidates(found);
    } catch (err) {
      setAlert({ type: 'danger', message: err.message });
    } finally {
      setSearching(false);
    }
  };

  const applyRange = (e) => {
    e.preventDefault();
    setPage(1);
    setApplied({ ...range });
  };

  const clearRange = () => {
    setRange({ date_from: '', date_to: '' });
    setPage(1);
    setApplied({ date_from: '', date_to: '' });
  };

  const timeline = pageOf(sections.timeline?.data?.logs);
  const favourites = pageOf(sections.favourites?.data);
  const logins = pageOf(sections.logins?.data);
  const ai = pageOf(sections.ai?.data);
  const interests = sections.interests?.data || [];
  const maxVisits = interests.reduce((m, r) => Math.max(m, Number(r.visit_count) || 0), 0);
  const credits = sections.credits?.data;

  return (
    <>
      <AlertModal alert={alert} onClose={() => setAlert(null)} />

      <CCard className="mb-4">
        <CCardHeader>
          <strong>Traveller</strong>
          <div className="text-body-secondary small fw-normal">
            Find an account by its id, or by the exact email, mobile or name on it — those columns
            are encrypted, so a partial match finds nobody rather than searching.
          </div>
        </CCardHeader>
        <CCardBody>
          <CForm onSubmit={search}>
            <CRow className="g-2 align-items-end">
              <CCol md={8}>
                <CFormLabel className="small mb-1">Id, email, mobile or name</CFormLabel>
                <CFormInput
                  size="sm"
                  value={term}
                  placeholder="42, or someone@example.com"
                  onChange={(e) => setTerm(e.target.value)}
                />
              </CCol>
              <CCol md={4}>
                <CButton
                  type="submit"
                  size="sm"
                  color="primary"
                  disabled={searching || !term.trim()}
                >
                  {searching ? <CSpinner size="sm" /> : 'Find'}
                </CButton>
                {current ? (
                  <CButton
                    size="sm"
                    color="secondary"
                    variant="outline"
                    className="ms-2"
                    onClick={() => navigate('/travellers')}
                  >
                    Clear
                  </CButton>
                ) : null}
              </CCol>
            </CRow>
          </CForm>

          {candidates && candidates.length === 0 ? (
            <CAlert color="warning" className="mt-3 mb-0 py-2 px-3">
              No account matches that exactly. Email, mobile and name have to match in full.
            </CAlert>
          ) : null}

          {candidates && candidates.length > 1 ? (
            <div className="mt-3">
              <div className="small text-body-secondary mb-1">
                {candidates.length} accounts match. Pick one:
              </div>
              {candidates.map((c) => (
                <CButton
                  key={c.id}
                  size="sm"
                  color="secondary"
                  variant="outline"
                  className="me-2 mb-2"
                  onClick={() => open(c.id)}
                >
                  #{c.id} {c.name}
                </CButton>
              ))}
            </div>
          ) : null}
        </CCardBody>
      </CCard>

      {!current ? (
        <CCard>
          <CCardBody className="text-center text-body-secondary py-5">
            Find a traveller above to see their activity, interests, favourites, logins and trip
            plans in one place.
          </CCardBody>
        </CCard>
      ) : (
        <>
          {/* Who they are */}
          <CCard className="mb-4">
            <CCardBody>
              <CRow className="align-items-center g-3">
                <CCol xs={12} md={1} className="text-center">
                  {user?.profile_picture ? (
                    <CImage
                      src={awsUrl(user.profile_picture)}
                      alt={user.name}
                      style={{ width: 60, height: 60, borderRadius: '50%', objectFit: 'cover' }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 60,
                        height: 60,
                        borderRadius: '50%',
                        backgroundColor: 'var(--cui-secondary-bg)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <CIcon
                        icon={cilUser}
                        size="xl"
                        style={{ color: 'var(--cui-secondary-color)' }}
                      />
                    </div>
                  )}
                </CCol>
                <CCol xs={12} md={7}>
                  <div className="fw-semibold">
                    {user?.name || (loading ? 'Loading…' : `Account #${current}`)}
                  </div>
                  <div className="small text-body-secondary">
                    {user?.email || '—'} · {user?.mobile || '—'}
                  </div>
                  <div className="small text-body-secondary">
                    Account #{current}
                    {user?.created_at ? ` · joined ${formatDay(user.created_at)}` : ''}
                  </div>
                </CCol>
                <CCol xs={12} md={4} className="text-md-end">
                  {(user?.roles || []).map((r) => (
                    <CBadge color="secondary" className="ms-1" key={r.id}>
                      {r.name}
                    </CBadge>
                  ))}
                  {credits ? (
                    <div className="small text-body-secondary mt-2">
                      {credits.balance} trip credit(s) · {credits.generations} generation(s)
                    </div>
                  ) : null}
                  {sections.credits?.error ? (
                    <div className="small text-danger mt-2">
                      Credit balance unavailable: {sections.credits.error}
                    </div>
                  ) : null}
                </CCol>
              </CRow>
            </CCardBody>
          </CCard>

          {/* Date range, applied to every section that accepts one */}
          <CCard className="mb-4">
            <CCardBody className="py-3">
              <CForm onSubmit={applyRange}>
                <CRow className="g-2 align-items-end">
                  <CCol md={3}>
                    <CFormLabel className="small mb-1">From</CFormLabel>
                    <CFormInput
                      type="date"
                      size="sm"
                      value={range.date_from}
                      onChange={(e) => setRange((p) => ({ ...p, date_from: e.target.value }))}
                    />
                  </CCol>
                  <CCol md={3}>
                    <CFormLabel className="small mb-1">To</CFormLabel>
                    <CFormInput
                      type="date"
                      size="sm"
                      value={range.date_to}
                      onChange={(e) => setRange((p) => ({ ...p, date_to: e.target.value }))}
                    />
                  </CCol>
                  <CCol md={6}>
                    <CButton type="submit" size="sm" color="primary" disabled={loading}>
                      Apply
                    </CButton>
                    <CButton
                      size="sm"
                      color="secondary"
                      variant="outline"
                      className="ms-2"
                      onClick={clearRange}
                      disabled={loading}
                    >
                      All time
                    </CButton>
                    <span className="small text-body-secondary ms-3">
                      The credit balance ignores this — a balance is always current.
                    </span>
                  </CCol>
                </CRow>
              </CForm>
            </CCardBody>
          </CCard>

          <CRow>
            {/* What they care about */}
            <CCol lg={6}>
              <CCard className="mb-4">
                <CCardHeader>
                  What they look at
                  <div className="text-body-secondary small fw-normal">
                    Categories of the sites they viewed or saved, most visited first.
                  </div>
                </CCardHeader>
                <CCardBody>
                  <SectionNote
                    loading={loading}
                    error={sections.interests?.error}
                    empty={!loading && interests.length === 0}
                  >
                    No site views in this period, so there is nothing to infer an interest from.
                  </SectionNote>
                  {!loading && interests.length > 0
                    ? interests.map((row) => (
                        <div className="mb-2" key={row.category_id}>
                          <div className="d-flex justify-content-between small">
                            <span>{row.category_name}</span>
                            <span className="text-body-secondary">{row.visit_count}</span>
                          </div>
                          <CProgress
                            thin
                            color="info"
                            value={maxVisits ? (Number(row.visit_count) / maxVisits) * 100 : 0}
                          />
                        </div>
                      ))
                    : null}
                </CCardBody>
              </CCard>
            </CCol>

            {/* Trip plans */}
            <CCol lg={6}>
              <CCard className="mb-4">
                <CCardHeader>
                  Trip plans
                  <div className="text-body-secondary small fw-normal">
                    What they asked the planner for, newest first.
                  </div>
                </CCardHeader>
                <CCardBody className="p-0">
                  <div className="px-3">
                    <SectionNote
                      loading={loading}
                      error={sections.ai?.error}
                      empty={!loading && ai.rows.length === 0}
                    >
                      They have not generated a trip in this period.
                    </SectionNote>
                  </div>
                  {!loading && ai.rows.length > 0 ? (
                    <CTable hover responsive className="mb-0 small">
                      <CTableHead>
                        <CTableRow>
                          <CTableHeaderCell>When</CTableHeaderCell>
                          <CTableHeaderCell>Type</CTableHeaderCell>
                          <CTableHeaderCell>Status</CTableHeaderCell>
                          <CTableHeaderCell className="text-end">Cost</CTableHeaderCell>
                        </CTableRow>
                      </CTableHead>
                      <CTableBody>
                        {ai.rows.map((log) => (
                          <CTableRow key={log.id}>
                            <CTableDataCell className="text-nowrap">
                              {formatDate(log.created_at)}
                            </CTableDataCell>
                            <CTableDataCell>
                              <code>{log.type}</code>
                            </CTableDataCell>
                            <CTableDataCell>
                              <CBadge color={statusColor(log.status)}>{log.status}</CBadge>
                              {log.flagged ? (
                                <CBadge color="warning" className="ms-1">
                                  flagged
                                </CBadge>
                              ) : null}
                            </CTableDataCell>
                            <CTableDataCell className="text-end">
                              {log.cost_inr > 0 ? `₹${Number(log.cost_inr).toFixed(4)}` : '—'}
                            </CTableDataCell>
                          </CTableRow>
                        ))}
                      </CTableBody>
                    </CTable>
                  ) : null}
                </CCardBody>
              </CCard>
            </CCol>
          </CRow>

          <CRow>
            {/* Favourites */}
            <CCol lg={6}>
              <CCard className="mb-4">
                <CCardHeader>
                  Saved and unsaved
                  <div className="text-body-secondary small fw-normal">
                    Each row is one tap of the favourite button, which is both adding and removing.
                  </div>
                </CCardHeader>
                <CCardBody className="p-0">
                  <div className="px-3">
                    <SectionNote
                      loading={loading}
                      error={sections.favourites?.error}
                      empty={!loading && favourites.rows.length === 0}
                    >
                      They have not saved anything in this period.
                    </SectionNote>
                  </div>
                  {!loading && favourites.rows.length > 0 ? (
                    <>
                      <CTable hover responsive className="mb-0 small">
                        <CTableHead>
                          <CTableRow>
                            <CTableHeaderCell>When</CTableHeaderCell>
                            <CTableHeaderCell>What</CTableHeaderCell>
                          </CTableRow>
                        </CTableHead>
                        <CTableBody>
                          {favourites.rows.map((log) => (
                            <CTableRow key={log.id}>
                              <CTableDataCell className="text-nowrap">
                                {formatDate(log.created_at)}
                              </CTableDataCell>
                              <CTableDataCell>
                                {log.entity_name || '—'}
                                <span className="text-body-secondary">
                                  {' '}
                                  {log.entity_type} #{log.entity_id}
                                </span>
                              </CTableDataCell>
                            </CTableRow>
                          ))}
                        </CTableBody>
                      </CTable>
                      <ShowingNote shown={favourites.rows.length} total={favourites.total} />
                    </>
                  ) : null}
                </CCardBody>
              </CCard>
            </CCol>

            {/* Logins */}
            <CCol lg={6}>
              <CCard className="mb-4">
                <CCardHeader>
                  Sessions
                  <div className="text-body-secondary small fw-normal">
                    Logins, logouts and the original registration.
                  </div>
                </CCardHeader>
                <CCardBody className="p-0">
                  <div className="px-3">
                    <SectionNote
                      loading={loading}
                      error={sections.logins?.error}
                      empty={!loading && logins.rows.length === 0}
                    >
                      No sign-in recorded in this period.
                    </SectionNote>
                  </div>
                  {!loading && logins.rows.length > 0 ? (
                    <>
                      <CTable hover responsive className="mb-0 small">
                        <CTableHead>
                          <CTableRow>
                            <CTableHeaderCell>When</CTableHeaderCell>
                            <CTableHeaderCell>Event</CTableHeaderCell>
                            <CTableHeaderCell>Platform</CTableHeaderCell>
                            <CTableHeaderCell>IP</CTableHeaderCell>
                          </CTableRow>
                        </CTableHead>
                        <CTableBody>
                          {logins.rows.map((log) => (
                            <CTableRow key={log.id}>
                              <CTableDataCell className="text-nowrap">
                                {formatDate(log.created_at)}
                              </CTableDataCell>
                              <CTableDataCell>
                                <code>{log.event_type}</code>
                              </CTableDataCell>
                              <CTableDataCell>
                                <CBadge color={platformColor(log.platform)}>
                                  {log.platform || '?'}
                                </CBadge>
                              </CTableDataCell>
                              <CTableDataCell className="text-body-secondary">
                                {log.ip_address || '—'}
                              </CTableDataCell>
                            </CTableRow>
                          ))}
                        </CTableBody>
                      </CTable>
                      <ShowingNote shown={logins.rows.length} total={logins.total} />
                    </>
                  ) : null}
                </CCardBody>
              </CCard>
            </CCol>
          </CRow>

          {/* Everything, in order */}
          <CCard className="mb-4">
            <CCardHeader className="d-flex justify-content-between align-items-center">
              <span>
                Everything they did{' '}
                <span className="text-body-secondary small">
                  ({Number(timeline.total).toLocaleString()} rows)
                </span>
              </span>
              {loading ? <CSpinner size="sm" /> : null}
            </CCardHeader>
            <CCardBody className="p-0">
              <div className="px-3">
                <SectionNote
                  loading={loading}
                  error={sections.timeline?.error}
                  empty={!loading && timeline.rows.length === 0}
                >
                  Nothing recorded for this account in this period.
                </SectionNote>
              </div>
              {!loading && timeline.rows.length > 0 ? (
                <CTable hover responsive className="mb-0 small">
                  <CTableHead>
                    <CTableRow>
                      <CTableHeaderCell>When</CTableHeaderCell>
                      <CTableHeaderCell>Event</CTableHeaderCell>
                      <CTableHeaderCell>What</CTableHeaderCell>
                      <CTableHeaderCell>Route</CTableHeaderCell>
                      <CTableHeaderCell>Platform</CTableHeaderCell>
                      <CTableHeaderCell className="text-center">OK</CTableHeaderCell>
                    </CTableRow>
                  </CTableHead>
                  <CTableBody>
                    {timeline.rows.map((log) => (
                      <CTableRow key={log.id}>
                        <CTableDataCell className="text-nowrap">
                          {formatDate(log.created_at)}
                        </CTableDataCell>
                        <CTableDataCell>
                          <code>{log.event_type}</code>
                        </CTableDataCell>
                        <CTableDataCell>
                          {log.entity_name ? (
                            <>
                              {log.entity_name}
                              <span className="text-body-secondary">
                                {' '}
                                {log.entity_type} #{log.entity_id}
                              </span>
                            </>
                          ) : (
                            <span className="text-body-secondary">—</span>
                          )}
                        </CTableDataCell>
                        <CTableDataCell className="text-body-secondary">{log.route}</CTableDataCell>
                        <CTableDataCell>
                          <CBadge color={platformColor(log.platform)}>{log.platform || '?'}</CBadge>
                        </CTableDataCell>
                        <CTableDataCell className="text-center">
                          <CBadge color={log.success ? 'success' : 'danger'}>
                            {log.success ? '✓' : '✗'}
                          </CBadge>
                        </CTableDataCell>
                      </CTableRow>
                    ))}
                  </CTableBody>
                </CTable>
              ) : null}
            </CCardBody>
          </CCard>

          {timeline.lastPage > 1 ? (
            <CPagination className="mt-3 justify-content-center" aria-label="Timeline pages">
              <CPaginationItem disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
                «
              </CPaginationItem>
              {Array.from({ length: Math.min(timeline.lastPage, 10) }, (_, i) => {
                const pg = page <= 5 ? i + 1 : page - 4 + i;
                if (pg > timeline.lastPage) return null;
                return (
                  <CPaginationItem key={pg} active={pg === page} onClick={() => setPage(pg)}>
                    {pg}
                  </CPaginationItem>
                );
              })}
              <CPaginationItem
                disabled={page === timeline.lastPage}
                onClick={() => setPage((p) => p + 1)}
              >
                »
              </CPaginationItem>
            </CPagination>
          ) : null}
        </>
      )}
    </>
  );
};

export default TravellerDetail;
