import React, { useCallback, useEffect, useState } from 'react';
import {
  CAlert,
  CBadge,
  CButton,
  CCard,
  CCardBody,
  CCardHeader,
  CCol,
  CFormInput,
  CRow,
  CSpinner,
  CTable,
  CTableBody,
  CTableDataCell,
  CTableHead,
  CTableHeaderCell,
  CTableRow,
} from '@coreui/react';
import PropTypes from 'prop-types';
import apiService from 'src/services/apiService';
import AlertModal from 'src/components/AlertModal';
import { parseApiMessage } from 'src/utils/apiMessages';

/**
 * AI Trip Planner — settings.
 *
 * Answers: tighten something right now, without a deploy.
 *
 * This screen earns its place because the backend runs Octane. Every change
 * that would otherwise be a code change means a pull, a restart and a wait —
 * and during an abuse spike you want a form submission, not a release.
 *
 * Each key is saved on its own, because each has its own bounds on the server
 * and a rejected value should not discard the others.
 */

/**
 * Keys the server will accept that may have no row yet.
 *
 * `ai/config` lists the `ai_configs` table, not the set of editable keys, so a
 * setting nobody has ever saved is absent from the response entirely — and a
 * key absent from the response renders nothing at all. The pacing ceilings
 * shipped as `AiConfig::get($key, $default)` call sites and were never seeded,
 * which is how the API came to accept six keys that this page did not show.
 *
 * The value here is the default the backend falls back to, so an unsaved row
 * displays the number actually in force rather than an empty box. Saving one
 * creates the row (`AiConfig::set` is an upsert).
 *
 * Descriptions are ours because a row that does not exist has none, and a row
 * created from this page gets a value but no description.
 */
const DECLARED = {
  pacing_max_family: {
    value: 4,
    description: 'Stops/day ceiling once anyone brings a child, or the type is "family"',
  },
  pacing_max_young_child: {
    value: 3,
    description: 'Stops/day ceiling when the youngest child is at or under the age below',
  },
  pacing_max_large_group: {
    value: 3,
    description: 'Stops/day ceiling once the party reaches the size below',
  },
  pacing_young_child_age: {
    value: 8,
    description: 'Counts as a young child at or under this age — also shapes the app’s age chips',
  },
  pacing_large_group_size: {
    value: 8,
    description: 'Adults + children at or above this count as a large group',
  },
  trip_types: {
    value: 'family,friends,couple,work',
    description: 'Trip types offered in the app, comma separated. Only "family" changes pacing',
  },
  max_note_chars: {
    value: 500,
    description: 'Longest free-text note a traveller may add to a trip; 0 removes the box entirely',
  },
};

/** The groups an operator actually thinks in, rather than alphabetical order. */
const GROUPS = [
  {
    title: 'The model',
    hint: 'Switching the driver to "fake" stops all spending immediately and keeps the feature working with a stub.',
    keys: ['ai_driver', 'ai_model', 'ai_timeout', 'usd_inr'],
  },
  {
    title: 'Cost control',
    hint: 'The ceiling is the circuit breaker. Past it, new questions are declined and cached plans keep being served.',
    keys: ['daily_spend_ceiling', 'cache_enabled', 'cache_ttl_hours', 'candidate_limit'],
  },
  {
    title: 'What a traveller gets free',
    hint: 'Changing the signup grant affects accounts that have not claimed theirs yet; it does not take credits back.',
    keys: ['free_plans_on_signup', 'free_plans_referral', 'rate_limit_per_hour', 'rate_limit_per_day'],
  },
  {
    title: 'Shape of a trip',
    hint: 'The app reads these from the server, so a change reaches phones on their next visit to the plan form — no release needed.',
    keys: [
      'max_days',
      'max_towns',
      'default_radius_km',
      'min_cart_places',
      'min_stops_per_day',
      'max_stops_per_day',
      'max_note_chars',
      'interest_parent_codes',
    ],
  },
  {
    title: 'Who is going, and how fast they move',
    hint: 'Each of these is a ceiling on stops per day, not a separate scale: every one that applies to a group is collected and the LOWEST wins, so a large family with a toddler gets the toddler’s pace. None of them can push a day below min_stops_per_day.',
    keys: [
      'trip_types',
      'pacing_max_family',
      'pacing_young_child_age',
      'pacing_max_young_child',
      'pacing_large_group_size',
      'pacing_max_large_group',
    ],
  },
];

const num = (byKey, key, fallback) => {
  const raw = byKey[key]?.value;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
};

/**
 * The age bands the planner serves for "how old is your youngest?".
 *
 * MIRRORS TripPlannerController::childAgeBands() — keep the two in step.
 *
 * It is duplicated rather than fetched because the point is to show an admin
 * what a number they have typed but NOT yet saved would do to the app's form.
 * There is no endpoint that answers that, and there should not be: the server
 * builds the bands from the saved value by design.
 */
const childAgeBands = (raw) => {
  const young = Math.min(17, Math.max(1, Number.parseInt(raw, 10) || 0));
  const split = Math.ceil(young / 2);
  const bands = [];

  if (split >= 2) {
    bands.push({ code: 'under', from: 0, to: split - 1 });
    bands.push({ code: 'mid', from: split, to: young });
  } else {
    // A threshold of 1 leaves nothing to split: one young band instead.
    bands.push({ code: 'mid', from: 0, to: young });
  }

  if (young < 17) {
    bands.push({ code: 'over', from: young + 1, to: null });
  }

  return bands;
};

/** Mirrors the app's own ageLabel() in TripWhereScreen, English copy. */
const bandLabel = (band) => {
  if (band.to === null) return `${band.from} or older`;
  if (band.from === 0) return `Under ${band.to + 1}`;
  return `${band.from} to ${band.to}`;
};

const bandLine = (raw) => childAgeBands(raw).map(bandLabel).join('  ·  ');

/**
 * What the age threshold does to the app's form.
 *
 * `pacing_young_child_age` is not only a pacing input: the planner generates
 * the app's age chips from it so that no band can straddle the threshold —
 * one tap must mean one pace. Moving the number therefore reshapes a form
 * this admin has never seen, on every phone, at its next launch. Nudging it
 * from 8 to 7 is not a tuning change, so it does not get a bare number box.
 */
const AgeBandPreview = ({ draft, saved }) => {
  const clean = (v) => String(v ?? '').trim();
  const pending = clean(draft) !== clean(saved);
  const parsed = Number.parseInt(draft, 10);
  // Two different problems, and calling both "clamping" would be wrong: the
  // server refuses anything over 17, while 0 saves fine and then builds its
  // bands as though it were 1.
  const blank = clean(draft) === '' || Number.isNaN(parsed);
  const refused = !blank && (parsed < 0 || parsed > 17);
  const clamped = !blank && parsed === 0;

  return (
    <div className="mt-2 small">
      <div className="text-body-secondary">
        The app asks “How old is your youngest?” with chips built from this number, so that no band
        can straddle it. Saved, it draws:
      </div>
      <div className="mt-1">
        <CBadge color="secondary" className="me-2">
          now
        </CBadge>
        <code>{bandLine(saved)}</code>
      </div>

      {pending ? (
        <CAlert color="warning" className="py-2 px-3 mt-2 mb-0">
          <div className="fw-semibold">
            {blank || refused ? 'This will not save.' : 'Saving this reshapes the form in the app.'}
          </div>
          {blank ? (
            <div className="mt-1">
              The server needs a whole number here, so an empty or non-numeric box comes back as an
              error and the chips stay as they are.
            </div>
          ) : null}
          {refused ? (
            <div className="mt-1">
              A child&apos;s age has to be 0–17. The server will refuse this, so the chips stay as
              they are.
            </div>
          ) : null}
          {!blank && !refused ? (
            <div className="mt-1">
              Chips become <code>{bandLine(draft)}</code> — on every phone, at its next launch. A
              traveller mid-way through planning sees the old chips until then.
            </div>
          ) : null}
          {clamped ? (
            <div className="mt-1">
              0 saves, but the chips above are built as though it were <strong>1</strong> — the band
              builder has no room to offer an age below the threshold. Pacing still compares against
              0, so only the youngest band would be paced as a young child.
            </div>
          ) : null}
        </CAlert>
      ) : null}
    </div>
  );
};

AgeBandPreview.propTypes = {
  draft: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
  saved: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
};

/** The trip types the app will offer, as the app will offer them. */
const TripTypesPreview = ({ draft }) => {
  const types = String(draft ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

  return (
    <div className="mt-2 small">
      <div>
        {types.length ? (
          types.map((t) => (
            <CBadge color="secondary" className="me-1" key={t}>
              {t}
            </CBadge>
          ))
        ) : (
          <span className="text-danger">No types — the app would show an empty choice.</span>
        )}
      </div>
      <div className="text-body-secondary mt-1">
        The app translates these codes, so a type it has no wording for shows as the code itself.
        Retiring one is safe: a trip arriving with a type that no longer exists gets the ordinary
        pace rather than an error.
      </div>
    </div>
  );
};

TripTypesPreview.propTypes = {
  draft: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
};

/** 0 is not a tighter limit, it is the box gone. */
const NoteBoxPreview = ({ draft }) => {
  const parsed = Number.parseInt(draft, 10);
  if (Number.isNaN(parsed)) return null;

  return (
    <div className="mt-2 small text-body-secondary">
      {parsed === 0
        ? 'At 0 the app stops drawing the note box at all — the planner is served available: false, so travellers will not see it.'
        : `Travellers get a ${parsed}-character box, with the app's counter drawn from this number.`}
    </div>
  );
};

NoteBoxPreview.propTypes = {
  draft: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
};

const EXTRAS = {
  pacing_young_child_age: (draft, row) => <AgeBandPreview draft={draft} saved={row.value} />,
  trip_types: (draft) => <TripTypesPreview draft={draft} />,
  max_note_chars: (draft) => <NoteBoxPreview draft={draft} />,
};

const Row = ({ row, onSave, saving }) => {
  const [value, setValue] = useState(row.value ?? '');
  const dirty = String(value) !== String(row.value ?? '');
  const extra = EXTRAS[row.key];

  // The server is the source of truth; a successful save or a reload replaces
  // whatever was typed here.
  useEffect(() => setValue(row.value ?? ''), [row.value]);

  return (
    <CRow className="align-items-start py-3 border-bottom g-2">
      <CCol md={4}>
        <code className="fw-semibold">{row.key}</code>
        {row.unset ? (
          <CBadge color="info" className="ms-2">
            default
          </CBadge>
        ) : null}
        <div className="text-body-secondary small">{row.description || '—'}</div>
        {row.unset ? (
          <div className="text-body-secondary small fst-italic">
            No row saved yet — this is the value the backend falls back to. Saving writes it down.
          </div>
        ) : null}
      </CCol>
      <CCol md={5}>
        <CFormInput
          size="sm"
          value={value}
          disabled={!row.editable}
          onChange={(e) => setValue(e.target.value)}
        />
        {extra ? extra(value, row) : null}
      </CCol>
      <CCol md={3} className="text-md-end">
        {row.editable ? (
          <CButton
            size="sm"
            color="primary"
            variant={dirty ? undefined : 'outline'}
            disabled={!dirty || saving}
            onClick={() => onSave(row.key, value)}
          >
            {saving ? <CSpinner size="sm" /> : 'Save'}
          </CButton>
        ) : (
          <CBadge color="secondary">read only</CBadge>
        )}
      </CCol>
    </CRow>
  );
};

Row.propTypes = {
  row: PropTypes.shape({
    key: PropTypes.string.isRequired,
    value: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
    description: PropTypes.string,
    editable: PropTypes.bool,
    unset: PropTypes.bool,
  }).isRequired,
  onSave: PropTypes.func.isRequired,
  saving: PropTypes.bool,
};

/**
 * The same resolution the server does, on a handful of real group shapes.
 *
 * MIRRORS Pacing::forFilters(). Six numbers whose effect is "the lowest that
 * applies wins" cannot be checked by reading them one at a time — this says
 * what a couple, a family and a minibus each end up with, from the values
 * currently saved.
 */
const resolve = (byKey, { adults, children, type, youngest }) => {
  const floor = Math.max(1, num(byKey, 'min_stops_per_day', 2));
  const ceilings = [Math.max(1, num(byKey, 'max_stops_per_day', 5))];

  if (type === 'family' || children > 0) {
    ceilings.push(num(byKey, 'pacing_max_family', DECLARED.pacing_max_family.value));
  }

  const youngAge = num(byKey, 'pacing_young_child_age', DECLARED.pacing_young_child_age.value);

  if (youngest !== null && youngest <= youngAge) {
    ceilings.push(num(byKey, 'pacing_max_young_child', DECLARED.pacing_max_young_child.value));
  }

  const large = num(byKey, 'pacing_large_group_size', DECLARED.pacing_large_group_size.value);

  if (adults + children >= large) {
    ceilings.push(num(byKey, 'pacing_max_large_group', DECLARED.pacing_max_large_group.value));
  }

  return Math.max(floor, Math.min(...ceilings));
};

const SHAPES = [
  { label: 'Two adults, couple', adults: 2, children: 0, type: 'couple', youngest: null },
  { label: 'Four friends', adults: 4, children: 0, type: 'friends', youngest: null },
  {
    label: 'Family, children all older',
    adults: 2,
    children: 2,
    type: 'family',
    youngest: 99,
  },
  { label: 'Family with a young child', adults: 2, children: 2, type: 'family', youngest: 3 },
  { label: 'Nine on a minibus', adults: 9, children: 0, type: 'friends', youngest: null },
  {
    label: 'Large family with a toddler',
    adults: 4,
    children: 5,
    type: 'family',
    youngest: 2,
  },
];

const PacingOutcomes = ({ byKey }) => (
  <CCard className="mb-4">
    <CCardHeader>
      What each group ends up with
      <div className="text-body-secondary small fw-normal">
        The values saved above, resolved the way the server resolves them. Change a ceiling and
        reload to see it move here.
      </div>
    </CCardHeader>
    <CCardBody className="pt-0">
      <CTable hover responsive className="mb-0 small">
        <CTableHead>
          <CTableRow>
            <CTableHeaderCell>Who is going</CTableHeaderCell>
            <CTableHeaderCell>Youngest</CTableHeaderCell>
            <CTableHeaderCell className="text-end">Stops a day</CTableHeaderCell>
          </CTableRow>
        </CTableHead>
        <CTableBody>
          {SHAPES.map((shape) => (
            <CTableRow key={shape.label}>
              <CTableDataCell>{shape.label}</CTableDataCell>
              <CTableDataCell className="text-body-secondary">
                {shape.youngest === null
                  ? 'not asked'
                  : shape.youngest === 99
                    ? 'above the threshold'
                    : shape.youngest}
              </CTableDataCell>
              <CTableDataCell className="text-end fw-semibold">
                {resolve(byKey, shape)}
              </CTableDataCell>
            </CTableRow>
          ))}
        </CTableBody>
      </CTable>
    </CCardBody>
  </CCard>
);

PacingOutcomes.propTypes = {
  byKey: PropTypes.object.isRequired,
};

const AiSettings = () => {
  const [rows, setRows] = useState([]);
  const [spend, setSpend] = useState(null);
  const [loading, setLoading] = useState(false);
  const [savingKey, setSavingKey] = useState(null);
  const [alert, setAlert] = useState(null);

  const fetchConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiService('POST', 'ai/config');
      if (!res.success) {
        setAlert({ type: 'danger', message: parseApiMessage(res.message) });
        return;
      }
      setRows(res.data.config || []);
      setSpend(res.data.spend || null);
    } catch (err) {
      setAlert({ type: 'danger', message: err.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchConfig();
  }, [fetchConfig]);

  const save = async (key, value) => {
    setSavingKey(key);
    try {
      const res = await apiService('POST', 'ai/updateConfig', { key, value });
      if (!res.success) {
        setAlert({ type: 'danger', message: parseApiMessage(res.message) });
        return;
      }
      setAlert({ type: 'success', message: `${key} is now ${res.data.value}. It is live already.` });
      // A key that had no row now has one, so it stops being a default.
      setRows((prev) =>
        prev.some((r) => r.key === key)
          ? prev.map((r) => (r.key === key ? { ...r, value: res.data.value, unset: false } : r))
          : [
              ...prev,
              {
                key,
                value: res.data.value,
                description: DECLARED[key]?.description,
                editable: true,
              },
            ],
      );
    } catch (err) {
      setAlert({ type: 'danger', message: err.message });
    } finally {
      setSavingKey(null);
    }
  };

  const served = Object.fromEntries(rows.map((r) => [r.key, r]));
  // A declared key with no row is shown at the backend's own default, rather
  // than not at all. Without this every pacing setting is invisible here.
  const byKey = { ...served };
  Object.entries(DECLARED).forEach(([key, meta]) => {
    if (!byKey[key]) {
      byKey[key] = {
        key,
        value: meta.value,
        description: meta.description,
        editable: true,
        unset: true,
      };
    } else if (!byKey[key].description) {
      // Rows created from this page carry a value but no description.
      byKey[key] = { ...byKey[key], description: meta.description };
    }
  });

  const grouped = new Set(GROUPS.flatMap((g) => g.keys));
  const ungrouped = rows.filter((r) => !grouped.has(r.key));

  return (
    <>
      <AlertModal alert={alert} onClose={() => setAlert(null)} />

      <div className="mb-3">
        <h4 className="mb-0">AI settings</h4>
        <div className="text-body-secondary small">
          Saved values take effect on the next request. No deploy, no restart.
        </div>
      </div>

      {spend && !spend.can_spend ? (
        <CAlert color="warning">
          Today&apos;s spend has reached the ceiling (₹{Number(spend.today).toFixed(2)} of ₹
          {Number(spend.ceiling).toFixed(2)}). New questions are being declined; cached plans are
          still served. Raise <code>daily_spend_ceiling</code> below to resume.
        </CAlert>
      ) : null}

      {loading ? (
        <div className="text-center py-5">
          <CSpinner color="primary" />
        </div>
      ) : (
        <>
          {GROUPS.map((group) => (
            <React.Fragment key={group.title}>
              <CCard className="mb-4">
                <CCardHeader>
                  {group.title}
                  <div className="text-body-secondary small fw-normal">{group.hint}</div>
                </CCardHeader>
                <CCardBody className="pt-0">
                  {group.keys
                    .filter((k) => byKey[k])
                    .map((k) => (
                      <Row key={k} row={byKey[k]} saving={savingKey === k} onSave={save} />
                    ))}
                </CCardBody>
              </CCard>

              {group.keys.includes('pacing_max_family') ? <PacingOutcomes byKey={byKey} /> : null}
            </React.Fragment>
          ))}

          {ungrouped.length > 0 ? (
            <CCard className="mb-4">
              <CCardHeader>
                Other
                <div className="text-body-secondary small fw-normal">
                  Rows this screen has no rule for. Changing one safely needs bounds, and guessing
                  them here is how a model id becomes unusable — so they are shown, not edited.
                </div>
              </CCardHeader>
              <CCardBody className="pt-0">
                {ungrouped.map((r) => (
                  <Row key={r.key} row={r} saving={false} onSave={save} />
                ))}
              </CCardBody>
            </CCard>
          ) : null}
        </>
      )}
    </>
  );
};

export default AiSettings;
