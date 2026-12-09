import { jsPDF } from 'jspdf';
import type { RuleConfig } from './models.ts';
import {
  LOYALTY_TIER_LABELS,
  type RiskOverviewDataset,
  type RiskOverviewFilters,
} from './riskOverview.ts';
import { autoTagReturnRequest, type ReturnAbuseTag } from './queueTags.ts';

export interface RiskOverviewPdfInput {
  dataset: RiskOverviewDataset;
  config: RuleConfig;
  filters: RiskOverviewFilters;
  generatedAt?: Date;
  scopeLabel?: string;
}

export interface FlaggedReturnPdfRow {
  requestId: string;
  date: string;
  region: string;
  tierLabel: string;
  riskScore: number;
  actionLabel: string;
  exposureValue: number;
  reasonCode: string;
  tags: ReturnAbuseTag[];
  customerEmail: string;
}

export interface ThirtyDayFlaggedReportData {
  startDate: string;
  endDate: string;
  generatedAtIso: string;
  scopeLabel: string;
  filterLabel: string;
  totalProcessed30d: number;
  flaggedReturns30d: number;
  flaggedHighRisk30d: number;
  flagRate30dPct: number;
  flaggedExposure30d: number;
  avgFlaggedRiskScore30d: number;
  deniedCount30d: number;
  manualReviewCount30d: number;
  estimatedFraudSavingsUsd: number;
  baselineDeniedValueUsd: number;
  incrementalSavingsUsd: number;
  baselinePolicyLabel: string;
  peakHighRiskLabel: string;
  tagCounts: Record<ReturnAbuseTag, number>;
  flaggedRows: FlaggedReturnPdfRow[];
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function extractYmd(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const dt = new Date(raw);
  if (!Number.isFinite(dt.getTime())) return null;
  return dt.toISOString().slice(0, 10);
}

function formatUsd(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: value >= 1000 ? 0 : 2,
  }).format(value);
}

function sanitizePdfText(raw: string, maxLen: number): string {
  const ascii = raw
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2192/g, '->')
    .replace(/\u00B7/g, '|')
    .replace(/[^\x20-\x7E]/g, ' ')
    .trim();
  if (ascii.length <= maxLen) return ascii;
  return `${ascii.slice(0, Math.max(1, maxLen - 3))}...`;
}

/**
 * Extracts and aggregates the last 30 days of flagged return activity from the
 * active Risk Overview dataset for executive PDF summary generation.
 */
export function build30DayFlaggedReportData(
  input: RiskOverviewPdfInput
): ThirtyDayFlaggedReportData {
  const { dataset, filters, generatedAt = new Date(), scopeLabel = 'All Merchants' } = input;
  const { startDate, endDate, totalProcessed30d, totalFlaggedHighRisk30d, peakHighRiskDay } =
    dataset.riskOverTime;

  const tagCounts: Record<ReturnAbuseTag, number> = {
    Wardrobing: 0,
    'Serial Swapping': 0,
    'Quantity Abuse': 0,
  };

  const flaggedRows: FlaggedReturnPdfRow[] = [];
  let flaggedExposure30d = 0;
  let flaggedRiskSum = 0;
  let deniedCount30d = 0;
  let manualReviewCount30d = 0;

  for (const row of dataset.matchingRows) {
    const isFlagged = row.decision.flagged || row.decision.action !== 'approve';
    if (!isFlagged) continue;

    const ymd = extractYmd(row.request.return_date);
    if (!ymd || ymd < startDate || ymd > endDate) continue;

    const tags = autoTagReturnRequest(row.decision, row.request);
    for (const tag of tags) {
      tagCounts[tag] += 1;
    }

    const val = Number.isFinite(row.decision.total_value) ? row.decision.total_value : 0;
    flaggedExposure30d += val;
    flaggedRiskSum += row.decision.risk_score;
    if (row.decision.action === 'deny') deniedCount30d += 1;
    else if (row.decision.action === 'manual_review') manualReviewCount30d += 1;

    flaggedRows.push({
      requestId: row.request.request_id,
      date: ymd,
      region: row.resolvedRegion,
      tierLabel: LOYALTY_TIER_LABELS[row.resolvedTier],
      riskScore: round1(row.decision.risk_score),
      actionLabel:
        row.decision.action === 'deny'
          ? 'Deny'
          : row.decision.action === 'manual_review'
            ? 'Review'
            : 'Flagged',
      exposureValue: round2(val),
      reasonCode: row.decision.reason_code?.code ?? '-',
      tags,
      customerEmail: row.request.customer?.email ?? '-',
    });
  }

  flaggedRows.sort((a, b) => {
    if (b.riskScore !== a.riskScore) return b.riskScore - a.riskScore;
    if (b.exposureValue !== a.exposureValue) return b.exposureValue - a.exposureValue;
    return b.date.localeCompare(a.date);
  });

  const flaggedReturns30d = flaggedRows.length;
  const flagRate30dPct =
    totalProcessed30d > 0 ? round1((flaggedReturns30d / totalProcessed30d) * 100) : 0;
  const avgFlaggedRiskScore30d =
    flaggedReturns30d > 0 ? round1(flaggedRiskSum / flaggedReturns30d) : 0;

  const filterParts: string[] = [];
  filterParts.push(filters.region === 'all' ? 'All Regions' : `Region: ${filters.region}`);
  filterParts.push(
    filters.loyaltyTier === 'all'
      ? 'All Loyalty Tiers'
      : `Tier: ${LOYALTY_TIER_LABELS[filters.loyaltyTier]}`
  );

  const peakHighRiskLabel = peakHighRiskDay
    ? `${peakHighRiskDay.shortLabel} (${peakHighRiskDay.flaggedHighRisk} high-risk)`
    : 'None';

  return {
    startDate,
    endDate,
    generatedAtIso: generatedAt.toISOString(),
    scopeLabel,
    filterLabel: filterParts.join(' | '),
    totalProcessed30d,
    flaggedReturns30d,
    flaggedHighRisk30d: totalFlaggedHighRisk30d,
    flagRate30dPct,
    flaggedExposure30d: round2(flaggedExposure30d),
    avgFlaggedRiskScore30d,
    deniedCount30d,
    manualReviewCount30d,
    estimatedFraudSavingsUsd: dataset.fraudSavings.deniedValueUsd,
    baselineDeniedValueUsd: dataset.fraudSavings.baselineDeniedValueUsd,
    incrementalSavingsUsd: dataset.fraudSavings.incrementalSavingsUsd,
    baselinePolicyLabel: dataset.fraudSavings.baselineShortLabel,
    peakHighRiskLabel,
    tagCounts,
    flaggedRows,
  };
}

export function buildRiskOverviewPdfFilename(
  startDate: string,
  endDate: string,
  filters: RiskOverviewFilters
): string {
  const parts = ['returns-fraud-30d-flagged', startDate, 'to', endDate];
  if (filters.region !== 'all') {
    parts.push(filters.region.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  }
  if (filters.loyaltyTier !== 'all') {
    parts.push(filters.loyaltyTier.toLowerCase());
  }
  return `${parts.join('-')}.pdf`;
}

/**
 * Generates an executive multi-section PDF summary report of the last 30 days
 * of flagged return activity using vector typography, tables, and a 30-day
 * daily trend chart.
 */
export function generateRiskOverviewPdfDocument(input: RiskOverviewPdfInput): jsPDF {
  const report = build30DayFlaggedReportData(input);
  const { dataset, config } = input;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'letter',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 612 pt
  const pageHeight = doc.internal.pageSize.getHeight(); // 792 pt
  const margin = 40;
  const contentWidth = pageWidth - margin * 2; // 532 pt
  let y = 42;

  const drawPageFooter = (pageNum: number, totalPages: number) => {
    doc.setDrawColor(218, 218, 224);
    doc.setLineWidth(0.5);
    doc.line(margin, pageHeight - 36, pageWidth - margin, pageHeight - 36);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(115, 115, 115);
    doc.text(
      `Returns Fraud Agent | 30-Day Flagged Activity Summary (${report.startDate} to ${report.endDate})`,
      margin,
      pageHeight - 23
    );
    doc.text(
      `Page ${pageNum} of ${totalPages}`,
      pageWidth - margin,
      pageHeight - 23,
      { align: 'right' }
    );
  };

  // Top Header Bar
  doc.setFillColor(12, 12, 12);
  doc.rect(margin, y, contentWidth, 3, 'F');
  y += 20;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.setTextColor(12, 12, 12);
  doc.text('30-Day Flagged Return Activity Summary', margin, y);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(95, 95, 102);
  doc.text(
    `Generated ${report.generatedAtIso.replace('T', ' ').slice(0, 19)} UTC`,
    pageWidth - margin,
    y - 2,
    { align: 'right' }
  );
  y += 15;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(72, 72, 78);
  doc.text(
    sanitizePdfText(
      `Window: ${report.startDate} to ${report.endDate}  |  ${report.filterLabel}  |  Scope: ${report.scopeLabel}  |  Thresholds: Review >= ${config.manualReviewThreshold}, Deny >= ${config.denyThreshold}`,
      118
    ),
    margin,
    y
  );
  y += 12;

  const signedDelta =
    report.incrementalSavingsUsd > 0
      ? `+${formatUsd(report.incrementalSavingsUsd)}`
      : report.incrementalSavingsUsd < 0
        ? `-${formatUsd(Math.abs(report.incrementalSavingsUsd))}`
        : formatUsd(0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(22, 101, 52);
  doc.text(
    sanitizePdfText(
      `Estimated Fraud Savings: ${formatUsd(report.estimatedFraudSavingsUsd)} denied vs. ${formatUsd(report.baselineDeniedValueUsd)} ${report.baselinePolicyLabel} (${signedDelta} net delta)`,
      118
    ),
    margin,
    y
  );
  y += 14;

  // 4-Column Executive KPI Strip
  const kpiGap = 8;
  const kpiW = (contentWidth - kpiGap * 3) / 4;
  const kpiH = 54;
  const kpis = [
    {
      label: 'FLAGGED (30D)',
      value: `${report.flaggedReturns30d}`,
      sub: `of ${report.totalProcessed30d} processed (${report.flagRate30dPct.toFixed(1)}%)`,
      accent: [12, 12, 12] as [number, number, number],
    },
    {
      label: 'HIGH-RISK FLAGGED',
      value: `${report.flaggedHighRisk30d}`,
      sub: `Peak: ${sanitizePdfText(report.peakHighRiskLabel, 24)}`,
      accent: [220, 38, 38] as [number, number, number],
    },
    {
      label: 'FLAGGED EXPOSURE',
      value: formatUsd(report.flaggedExposure30d),
      sub: `${report.deniedCount30d} deny / ${report.manualReviewCount30d} review`,
      accent: [12, 12, 12] as [number, number, number],
    },
    {
      label: 'MEAN FLAGGED RISK',
      value: `${report.avgFlaggedRiskScore30d.toFixed(1)} / 100`,
      sub: `Wardrobe ${report.tagCounts.Wardrobing} | Swap ${report.tagCounts['Serial Swapping']}`,
      accent: [180, 83, 9] as [number, number, number],
    },
  ];

  kpis.forEach((kpi, idx) => {
    const x = margin + idx * (kpiW + kpiGap);
    doc.setDrawColor(218, 218, 224);
    doc.setFillColor(250, 250, 250);
    doc.setLineWidth(0.75);
    doc.roundedRect(x, y, kpiW, kpiH, 3, 3, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(115, 115, 122);
    doc.text(kpi.label, x + 8, y + 13);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13.5);
    doc.setTextColor(kpi.accent[0], kpi.accent[1], kpi.accent[2]);
    doc.text(kpi.value, x + 8, y + 31);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 100, 106);
    doc.text(sanitizePdfText(kpi.sub, 27), x + 8, y + 45);
  });
  y += kpiH + 18;

  // 30-Day Risk-over-Time Vector Mini-Chart
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(12, 12, 12);
  doc.text('Risk-over-Time: Daily Flagged High-Risk vs. Total Processed (Last 30 Days)', margin, y);

  // Legend right-aligned
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(82, 82, 91);
  doc.setDrawColor(115, 115, 122);
  doc.setLineWidth(1.4);
  doc.line(pageWidth - margin - 165, y - 3, pageWidth - margin - 153, y - 3);
  doc.text('Total Processed', pageWidth - margin - 149, y);

  doc.setDrawColor(220, 38, 38);
  doc.setLineWidth(1.6);
  doc.line(pageWidth - margin - 82, y - 3, pageWidth - margin - 70, y - 3);
  doc.text('Flagged High-Risk', pageWidth - margin - 66, y);

  y += 8;

  const chartBoxH = 82;
  doc.setDrawColor(226, 226, 232);
  doc.setFillColor(255, 255, 255);
  doc.setLineWidth(0.75);
  doc.roundedRect(margin, y, contentWidth, chartBoxH, 3, 3, 'FD');

  const days = dataset.riskOverTime.days;
  const maxYVal = Math.max(
    1,
    ...days.map((d) => Math.max(d.totalProcessed, d.flaggedHighRisk))
  );
  const plotLeft = margin + 26;
  const plotRight = margin + contentWidth - 12;
  const plotTop = y + 10;
  const plotBottom = y + chartBoxH - 18;
  const plotW = plotRight - plotLeft;
  const plotH = plotBottom - plotTop;

  // Horizontal grid lines (0, mid, max)
  doc.setDrawColor(236, 236, 240);
  doc.setLineWidth(0.5);
  doc.line(plotLeft, plotTop, plotRight, plotTop);
  doc.line(plotLeft, plotTop + plotH / 2, plotRight, plotTop + plotH / 2);
  doc.line(plotLeft, plotBottom, plotRight, plotBottom);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(125, 125, 132);
  doc.text(String(maxYVal), plotLeft - 5, plotTop + 2.5, { align: 'right' });
  doc.text('0', plotLeft - 5, plotBottom + 2, { align: 'right' });

  const xForIdx = (idx: number) =>
    plotLeft + (days.length > 1 ? (idx / (days.length - 1)) * plotW : plotW / 2);
  const yForVal = (val: number) => plotBottom - (val / maxYVal) * plotH;

  // Total Processed line
  doc.setDrawColor(115, 115, 122);
  doc.setLineWidth(1.25);
  for (let i = 1; i < days.length; i += 1) {
    doc.line(
      xForIdx(i - 1),
      yForVal(days[i - 1].totalProcessed),
      xForIdx(i),
      yForVal(days[i].totalProcessed)
    );
  }

  // Flagged High-Risk line
  doc.setDrawColor(220, 38, 38);
  doc.setLineWidth(1.6);
  for (let i = 1; i < days.length; i += 1) {
    doc.line(
      xForIdx(i - 1),
      yForVal(days[i - 1].flaggedHighRisk),
      xForIdx(i),
      yForVal(days[i].flaggedHighRisk)
    );
  }

  // Highlight non-zero high-risk dots
  doc.setFillColor(220, 38, 38);
  days.forEach((d, idx) => {
    if (d.flaggedHighRisk > 0) {
      doc.circle(xForIdx(idx), yForVal(d.flaggedHighRisk), 2, 'F');
    }
  });

  // X-axis date ticks (start, mid, end)
  if (days.length > 0) {
    const midIdx = Math.floor(days.length / 2);
    doc.setFontSize(7);
    doc.setTextColor(115, 115, 122);
    doc.text(days[0].shortLabel, plotLeft, plotBottom + 11);
    doc.text(days[midIdx].shortLabel, xForIdx(midIdx), plotBottom + 11, {
      align: 'center',
    });
    doc.text(days[days.length - 1].shortLabel, plotRight, plotBottom + 11, {
      align: 'right',
    });
  }

  y += chartBoxH + 14;

  // Abuse Tag Attribution Summary Strip
  doc.setFillColor(247, 247, 249);
  doc.setDrawColor(226, 226, 232);
  doc.setLineWidth(0.6);
  doc.roundedRect(margin, y, contentWidth, 24, 3, 3, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(30, 30, 34);
  doc.text('Auto-Tag Breakdown (30d Flagged):', margin + 10, y + 14.5);

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(75, 75, 82);
  doc.text(
    `Wardrobing: ${report.tagCounts.Wardrobing}   |   Serial Swapping: ${report.tagCounts['Serial Swapping']}   |   Quantity Abuse: ${report.tagCounts['Quantity Abuse']}`,
    margin + 172,
    y + 14.5
  );
  y += 38;

  // Side-by-side Regional & Loyalty Tier Summary Tables
  const halfGap = 14;
  const halfW = (contentWidth - halfGap) / 2;
  const leftX = margin;
  const rightX = margin + halfW + halfGap;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(12, 12, 12);
  doc.text('Regional Risk Breakdown', leftX, y);
  doc.text('Loyalty Tier Breakdown', rightX, y);
  y += 8;

  const drawMiniTable = (
    x: number,
    startY: number,
    headers: [string, string, string, string],
    tableRows: Array<[string, string, string, string]>
  ): number => {
    let curY = startY;
    const colOffsets = [6, halfW - 118, halfW - 64, halfW - 6];

    doc.setFillColor(244, 244, 246);
    doc.rect(x, curY, halfW, 17, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(82, 82, 91);
    doc.text(headers[0], x + colOffsets[0], curY + 11.5);
    doc.text(headers[1], x + colOffsets[1], curY + 11.5, { align: 'right' });
    doc.text(headers[2], x + colOffsets[2], curY + 11.5, { align: 'right' });
    doc.text(headers[3], x + colOffsets[3], curY + 11.5, { align: 'right' });
    curY += 17;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    for (const r of tableRows) {
      doc.setDrawColor(236, 236, 240);
      doc.setLineWidth(0.5);
      doc.line(x, curY, x + halfW, curY);
      doc.setTextColor(24, 24, 27);
      doc.text(sanitizePdfText(r[0], 16), x + colOffsets[0], curY + 11.5);
      doc.setTextColor(82, 82, 91);
      doc.text(r[1], x + colOffsets[1], curY + 11.5, { align: 'right' });
      doc.text(r[2], x + colOffsets[2], curY + 11.5, { align: 'right' });
      doc.setTextColor(24, 24, 27);
      doc.text(r[3], x + colOffsets[3], curY + 11.5, { align: 'right' });
      curY += 16;
    }

    doc.setDrawColor(218, 218, 224);
    doc.setLineWidth(0.6);
    doc.rect(x, startY, halfW, curY - startY);
    return curY;
  };

  const activeRegions = dataset.byRegion
    .filter((r) => r.total > 0)
    .sort((a, b) => b.exposureValue - a.exposureValue);
  const regionTableRows: Array<[string, string, string, string]> =
    activeRegions.length > 0
      ? activeRegions.map((r) => [
          r.region,
          `${r.flagged}/${r.total}`,
          r.avgRiskScore.toFixed(1),
          formatUsd(r.exposureValue),
        ])
      : [['No data', '0/0', '0.0', '$0']];

  const tierTableRows: Array<[string, string, string, string]> = dataset.byLoyaltyTier
    .filter((t) => t.total > 0)
    .map((t) => [
      t.label,
      `${t.flagged}/${t.total}`,
      t.avgRiskScore.toFixed(1),
      formatUsd(t.exposureValue),
    ]);
  if (tierTableRows.length === 0) {
    tierTableRows.push(['No data', '0/0', '0.0', '$0']);
  }

  const endRegionY = drawMiniTable(
    leftX,
    y,
    ['Region', 'Flagged', 'Mean Risk', 'Exposure'],
    regionTableRows
  );
  const endTierY = drawMiniTable(
    rightX,
    y,
    ['Loyalty Tier', 'Flagged', 'Mean Risk', 'Exposure'],
    tierTableRows
  );

  y = Math.max(endRegionY, endTierY) + 20;

  // Itemized 30-Day Flagged Return Activity Ledger (auto-paginating)
  const ensureSpace = (neededHeight: number) => {
    if (y + neededHeight > pageHeight - 48) {
      doc.addPage();
      y = 44;
      return true;
    }
    return false;
  };

  ensureSpace(64);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(12, 12, 12);
  doc.text(
    `Flagged Return Activity Ledger (${report.flaggedRows.length} ${
      report.flaggedRows.length === 1 ? 'case' : 'cases'
    } in last 30 days)`,
    margin,
    y
  );
  y += 9;

  const drawLedgerHeader = () => {
    doc.setFillColor(20, 20, 22);
    doc.rect(margin, y, contentWidth, 18, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(255, 255, 255);
    doc.text('Request ID', margin + 6, y + 12);
    doc.text('Date', margin + 74, y + 12);
    doc.text('Region / Tier', margin + 128, y + 12);
    doc.text('Action', margin + 216, y + 12);
    doc.text('Score', margin + 276, y + 12, { align: 'right' });
    doc.text('Value', margin + 332, y + 12, { align: 'right' });
    doc.text('Code', margin + 344, y + 12);
    doc.text('Auto-Tags', margin + 394, y + 12);
    y += 18;
  };

  drawLedgerHeader();

  if (report.flaggedRows.length === 0) {
    doc.setDrawColor(226, 226, 232);
    doc.setLineWidth(0.5);
    doc.rect(margin, y, contentWidth, 24);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(115, 115, 122);
    doc.text(
      'No flagged return activity recorded within this 30-day filter slice.',
      margin + 10,
      y + 15
    );
    y += 24;
  } else {
    report.flaggedRows.forEach((row, index) => {
      const addedPage = ensureSpace(20);
      if (addedPage) {
        drawLedgerHeader();
      }

      if (index % 2 === 1) {
        doc.setFillColor(249, 249, 251);
        doc.rect(margin, y, contentWidth, 18, 'F');
      }
      doc.setDrawColor(232, 232, 238);
      doc.setLineWidth(0.45);
      doc.line(margin, y + 18, margin + contentWidth, y + 18);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(18, 18, 20);
      doc.text(sanitizePdfText(row.requestId, 13), margin + 6, y + 12);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(82, 82, 91);
      doc.text(row.date, margin + 74, y + 12);
      doc.text(
        sanitizePdfText(`${row.region} / ${row.tierLabel}`, 18),
        margin + 128,
        y + 12
      );

      if (row.actionLabel === 'Deny') {
        doc.setTextColor(220, 38, 38);
      } else {
        doc.setTextColor(180, 83, 9);
      }
      doc.setFont('helvetica', 'bold');
      doc.text(row.actionLabel, margin + 216, y + 12);

      doc.setTextColor(18, 18, 20);
      doc.text(row.riskScore.toFixed(1), margin + 276, y + 12, { align: 'right' });

      doc.setFont('helvetica', 'normal');
      doc.text(formatUsd(row.exposureValue), margin + 332, y + 12, { align: 'right' });
      doc.setTextColor(82, 82, 91);
      doc.text(sanitizePdfText(row.reasonCode, 9), margin + 344, y + 12);
      doc.text(
        sanitizePdfText(row.tags.length > 0 ? row.tags.join(', ') : '-', 28),
        margin + 394,
        y + 12
      );

      y += 18;
    });
  }

  // Footers across every page
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    drawPageFooter(p, totalPages);
  }

  return doc;
}

/**
 * Generates and downloads the 30-day flagged return activity PDF report in the browser
 * without opening popups (iframe-safe blob anchor download).
 */
export function downloadRiskOverviewPdf(input: RiskOverviewPdfInput): {
  filename: string;
  flaggedCount: number;
} {
  const reportData = build30DayFlaggedReportData(input);
  const doc = generateRiskOverviewPdfDocument(input);
  const filename = buildRiskOverviewPdfFilename(
    reportData.startDate,
    reportData.endDate,
    input.filters
  );

  const blob = doc.output('blob');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);

  return { filename, flaggedCount: reportData.flaggedReturns30d };
}
