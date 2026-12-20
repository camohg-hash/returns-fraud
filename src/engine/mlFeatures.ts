import type {
  MachineLearningFeatures,
  MlFeatureContribution,
  MlRiskAssessment,
  ReturnRequest,
} from './models.ts';

const MS_PER_MIN = 1000 * 60;

function toFiniteNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function computeDelayMinutes(startIso: string | undefined, endIso: string | undefined): number {
  if (!startIso || !endIso) return 1440;
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 1440;
  return Math.max(0, round2((end - start) / MS_PER_MIN));
}

export function extractMachineLearningFeatures(
  request: ReturnRequest,
  totalValue: number
): MachineLearningFeatures {
  const ml = request.ml_features ?? {};
  const gc = request.gift_card_load_event ?? request.GiftcardLoad;

  const rawLoadAmount =
    ml.load_amount ??
    gc?.load_amount ??
    gc?.load_amout ??
    request.gift_card_loaded_amount ??
    totalValue;
  const loadAmount = Math.max(0, round2(toFiniteNumber(rawLoadAmount, totalValue)));

  const hasExplicitTender =
    ml.tender_amount !== undefined || gc?.tender_amount !== undefined;
  let tenderAmount: number;
  if (hasExplicitTender) {
    tenderAmount = Math.max(
      0,
      round2(toFiniteNumber(ml.tender_amount ?? gc?.tender_amount, 0))
    );
  } else if (request.gift_card_payment_recorded === false) {
    tenderAmount = 0;
  } else {
    tenderAmount = loadAmount;
  }

  const computedGap = Math.max(0, round2(loadAmount - tenderAmount));
  const paymentGap =
    ml.payment_gap !== undefined
      ? Math.max(0, round2(toFiniteNumber(ml.payment_gap, computedGap)))
      : gc?.payment_gap !== undefined
        ? Math.max(0, round2(toFiniteNumber(gc.payment_gap, computedGap)))
        : computedGap;

  const actStatus = String(gc?.activation_status ?? '').trim().toLowerCase();
  const activationFlag =
    ml.activation_flag !== undefined
      ? Boolean(ml.activation_flag)
      : gc?.activation_flag !== undefined
        ? Boolean(gc.activation_flag)
        : Boolean(request.gift_card_activated) ||
          ['activated', 'active', 'spent', 'drained', 'redeemed'].includes(actStatus);

  const employeeOverrideFlag = Boolean(
    ml.employee_override_flag ??
      request.employee_override_flag ??
      gc?.employee_override_flag ??
      false
  );

  const managerOverrideFlag = Boolean(
    ml.manager_override_flag ??
      request.manager_override_flag ??
      gc?.manager_override_flag ??
      false
  );

  const registerId =
    String(
      ml.register_id ??
        request.register_id ??
        gc?.register_id ??
        (gc || request.purchase_store_id ? 'REG-POS-01' : 'REG-WEB-01')
    ).trim() || 'REG-WEB-01';

  const storeId =
    String(
      ml.store_id ??
        gc?.store_id ??
        request.purchase_store_id ??
        request.return_store_id ??
        'STR-ONLINE'
    ).trim() || 'STR-ONLINE';

  const rawRedemptionDelay =
    ml.redemption_delay ??
    request.redemption_delay ??
    gc?.redemption_delay;
  const redemptionDelay =
    rawRedemptionDelay !== undefined
      ? Math.max(0, round2(toFiniteNumber(rawRedemptionDelay, 0)))
      : computeDelayMinutes(gc?.load_timestamp ?? request.order_date, request.return_date);

  const customerId =
    String(
      ml.customer_id ??
        gc?.customer_id ??
        request.customer?.customer_id ??
        'CUST-UNKNOWN'
    ).trim() || 'CUST-UNKNOWN';

  const employeeRiskScore = clamp(
    round2(
      toFiniteNumber(
        ml.employee_risk_score ??
          request.employee_risk_score ??
          gc?.employee_risk_score,
        0
      )
    ),
    0,
    100
  );

  const storeRiskScore = clamp(
    round2(
      toFiniteNumber(
        ml.store_risk_score ??
          request.store_risk_score ??
          gc?.store_risk_score,
        0
      )
    ),
    0,
    100
  );

  return {
    load_amount: loadAmount,
    tender_amount: tenderAmount,
    payment_gap: paymentGap,
    activation_flag: activationFlag,
    employee_override_flag: employeeOverrideFlag,
    manager_override_flag: managerOverrideFlag,
    register_id: registerId,
    store_id: storeId,
    redemption_delay: redemptionDelay,
    customer_id: customerId,
    employee_risk_score: employeeRiskScore,
    store_risk_score: storeRiskScore,
  };
}

export function hasExplicitMlRiskSignal(features: MachineLearningFeatures): boolean {
  const unfundedActivated = features.payment_gap > 0 && features.activation_flag;
  const highPaymentGap = features.payment_gap >= 50;
  const overrideUsed = features.employee_override_flag || features.manager_override_flag;
  const highEntityRisk =
    features.employee_risk_score >= 60 || features.store_risk_score >= 60;
  const rapidDrain =
    features.activation_flag &&
    features.redemption_delay <= 15 &&
    (features.payment_gap > 0 || overrideUsed || features.employee_risk_score >= 50);

  return unfundedActivated || highPaymentGap || overrideUsed || highEntityRisk || rapidDrain;
}

export function scoreMachineLearningFeatures(
  features: MachineLearningFeatures
): MlRiskAssessment {
  const gapRatio =
    features.load_amount > 0
      ? clamp(features.payment_gap / features.load_amount, 0, 1)
      : features.payment_gap > 0
        ? 1
        : 0;
  const tenderCoverage =
    features.load_amount > 0
      ? clamp(features.tender_amount / features.load_amount, 0, 1)
      : 1;
  const loadNorm = clamp(features.load_amount / 1000, 0, 1);
  const actNorm = features.activation_flag ? 1 : 0;
  const empOverrideNorm = features.employee_override_flag ? 1 : 0;
  const mgrOverrideNorm = features.manager_override_flag ? 1 : 0;
  const rapidDelayNorm =
    features.activation_flag || features.payment_gap > 0 || features.employee_override_flag
      ? clamp(1 - features.redemption_delay / 60, 0, 1)
      : 0;
  const empRiskNorm = clamp(features.employee_risk_score / 100, 0, 1);
  const storeRiskNorm = clamp(features.store_risk_score / 100, 0, 1);

  const intercept = -2.2;
  const contributions: MlFeatureContribution[] = [
    {
      feature: 'payment_gap',
      value: features.payment_gap,
      normalized: round2(gapRatio),
      weight: 3.4,
      contribution: round2(gapRatio * 3.4),
    },
    {
      feature: 'activation_flag',
      value: features.activation_flag,
      normalized: actNorm,
      weight: features.payment_gap > 0 ? 1.8 : 0.25,
      contribution: round2(actNorm * (features.payment_gap > 0 ? 1.8 : 0.25)),
    },
    {
      feature: 'employee_override_flag',
      value: features.employee_override_flag,
      normalized: empOverrideNorm,
      weight: 1.5,
      contribution: round2(empOverrideNorm * 1.5),
    },
    {
      feature: 'manager_override_flag',
      value: features.manager_override_flag,
      normalized: mgrOverrideNorm,
      weight: 1.35,
      contribution: round2(mgrOverrideNorm * 1.35),
    },
    {
      feature: 'redemption_delay',
      value: features.redemption_delay,
      normalized: round2(rapidDelayNorm),
      weight: 1.4,
      contribution: round2(rapidDelayNorm * 1.4),
    },
    {
      feature: 'employee_risk_score',
      value: features.employee_risk_score,
      normalized: round2(empRiskNorm),
      weight: 2.1,
      contribution: round2(empRiskNorm * 2.1),
    },
    {
      feature: 'store_risk_score',
      value: features.store_risk_score,
      normalized: round2(storeRiskNorm),
      weight: 1.5,
      contribution: round2(storeRiskNorm * 1.5),
    },
    {
      feature: 'load_amount',
      value: features.load_amount,
      normalized: round2(loadNorm),
      weight: 0.65,
      contribution: round2(loadNorm * 0.65),
    },
    {
      feature: 'tender_amount',
      value: features.tender_amount,
      normalized: round2(tenderCoverage),
      weight: -1.4,
      contribution: round2(tenderCoverage * -1.4),
    },
  ];

  const logit =
    intercept + contributions.reduce((sum, item) => sum + item.contribution, 0);
  const probability = 1 / (1 + Math.exp(-logit));
  const mlRiskScore = Number((probability * 100).toFixed(1));

  let riskBand: MlRiskAssessment['risk_band'] = 'low';
  if (mlRiskScore >= 80) {
    riskBand = 'critical';
  } else if (mlRiskScore >= 60) {
    riskBand = 'high';
  } else if (mlRiskScore >= 35) {
    riskBand = 'elevated';
  }

  const topContributors = [...contributions]
    .filter((c) => Math.abs(c.contribution) > 0)
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));

  return {
    model_version: 'rule-based-estimate-v1',
    ml_risk_score: mlRiskScore,
    fraud_probability: Number(probability.toFixed(4)),
    risk_band: riskBand,
    features,
    top_contributors: topContributors,
  };
}
