/**
 * The names of aggregate functions, for click-to-filter: whether a select item's condition goes to
 * HAVING. It is a short list of its own, so
 * the logic layer that builds the result menus at boot does not load the editor's function lists
 * (`sqlFunctions*.ts`, 57 KB). A test keeps it in step with those lists: every aggregate there is an
 * aggregate here. Pure.
 */
import type { SqlDialect } from '@shared/providers/sql/sqlTokens';

const POSTGRESQL = new Set(
  (
    'count sum avg min max bool_and bool_or every string_agg array_agg json_agg jsonb_agg ' +
    'json_object_agg jsonb_object_agg json_objectagg json_arrayagg stddev stddev_pop stddev_samp ' +
    'variance var_pop var_samp corr covar_pop covar_samp regr_avgx regr_avgy regr_count ' +
    'regr_intercept regr_r2 regr_slope regr_sxx regr_sxy regr_syy bit_and bit_or bit_xor ' +
    'percentile_cont percentile_disc mode xmlagg range_agg range_intersect_agg any_value'
  ).split(' ')
);

const CLICKHOUSE = new Set(
  (
    'count sum avg min max any anylast anyheavy argmin argmax uniq uniqexact uniqcombined ' +
    'uniqcombined64 uniqhll12 uniqtheta grouparray groupuniqarray grouparrayinsertat ' +
    'grouparraymovingsum grouparraymovingavg grouparraysample groupbitand groupbitor groupbitxor ' +
    'groupbitmap groupconcat quantile quantiles quantileexact quantileexactweighted quantiletiming ' +
    'quantiletdigest quantiledeterministic quantilebfloat16 quantilesexact quantilestdigest median ' +
    'medianexact mediantiming mediantdigest topk topkweighted summap minmap maxmap stddevpop ' +
    'stddevsamp varpop varsamp covarpop covarsamp corr simplelinearregression sumwithoverflow ' +
    'sumkahan avgweighted entropy skewpop skewsamp kurtpop kurtsamp sumcount categoricalinformationvalue ' +
    'histogram sequencematch sequencecount windowfunnel retention first_value last_value ' +
    'boundingratio deltasum deltasumtimestamp exponentialmovingaverage intervallengthsum ' +
    'maxintersections mannwhitneyutest studentttest welchttest meanztest rankcorr theilsu ' +
    'cramersv contingency uniqupto anylast_respect_nulls'
  ).split(' ')
);

/** ClickHouse's combinators: `sumIf`, `uniqArray`, `countState` are aggregates of their base. */
const COMBINATORS = [
  'mergestate',
  'state',
  'merge',
  'if',
  'array',
  'ornull',
  'ordefault',
  'resample',
  'foreach',
  'distinct',
  'map',
  'argmin',
  'argmax'
];

/** Whether `name` names an aggregate function of `dialect`. */
export function isAggregateName(dialect: SqlDialect, name: string): boolean {
  const lower = name.toLowerCase();
  if (dialect === 'postgresql') return POSTGRESQL.has(lower);
  if (CLICKHOUSE.has(lower)) return true;
  // One or more combinators on a known base.
  let base = lower;
  for (let changed = true; changed; ) {
    changed = false;
    for (const suffix of COMBINATORS) {
      if (base.length > suffix.length && base.endsWith(suffix)) {
        base = base.slice(0, -suffix.length);
        if (CLICKHOUSE.has(base)) return true;
        changed = true;
        break;
      }
    }
  }
  return false;
}
