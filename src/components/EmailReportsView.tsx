import { ChangeEvent, useEffect, useMemo, useRef, useState } from 'react';
import { copyText } from '../copyText';
import { sessionPost } from '../workspaceApi';
import {
  ArrowUpRight,
  Bookmark,
  Check,
  Clock,
  Copy,
  Download,
  FileCode2,
  FileText,
  Mail,
  Play,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import { RuleConfig, SIGNAL_METADATA } from '../engine/models';
import {
  BUILT_IN_EMAIL_TEMPLATES,
  EmailReportSectionId,
  EmailReportTemplate,
  EvaluatedReturnRow,
  REPORT_SECTION_META,
  ReportDispatchLogEntry,
  ReportScheduleCadence,
  SUBJECT_TOKENS,
  extractDateOnly,
  formatMoney,
  generateEmailReport,
  getAvailableReportDates,
  isValidEmail,
  loadCustomEmailTemplates,
  loadReportDispatchHistory,
  parseEmailList,
  saveCustomEmailTemplates,
  saveReportDispatchHistory,
} from '../engine/emailReportGenerator';
import { useToast } from '../toast';

interface EmailReportsViewProps {
  rows: EvaluatedReturnRow[];
  config: RuleConfig;
  onInspectInQueue: (requestId: string) => void;
}

type PreviewTab = 'formatted' | 'plain_text' | 'html_source';

function cloneTemplate(tpl: EmailReportTemplate): EmailReportTemplate {
  return {
    ...tpl,
    recipients: [...tpl.recipients],
    cc: [...tpl.cc],
    includeSections: { ...tpl.includeSections },
    schedule: { ...tpl.schedule },
  };
}

function triggerFileDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function formatCadenceLabel(cadence: ReportScheduleCadence): string {
  if (cadence === 'daily') return 'Daily';
  if (cadence === 'weekdays') return 'Weekdays';
  if (cadence === 'weekly') return 'Weekly (Mon)';
  return 'Manual only';
}

function formatTimestampShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function EmailReportsView({
  rows,
  config,
  onInspectInQueue,
}: EmailReportsViewProps) {
  const [customTemplates, setCustomTemplates] = useState<EmailReportTemplate[]>([]);
  // Saved templates and the send log load from the server; nothing is saved until they have loaded.
  const [storeLoaded, setStoreLoaded] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    BUILT_IN_EMAIL_TEMPLATES[0].id
  );
  const [draft, setDraft] = useState<EmailReportTemplate>(() =>
    cloneTemplate(BUILT_IN_EMAIL_TEMPLATES[0])
  );
  const [recipientsInput, setRecipientsInput] = useState<string>(
    BUILT_IN_EMAIL_TEMPLATES[0].recipients.join(', ')
  );
  const [ccInput, setCcInput] = useState<string>(
    BUILT_IN_EMAIL_TEMPLATES[0].cc.join(', ')
  );
  const [dateFilter, setDateFilter] = useState<string>('all');
  const [previewTab, setPreviewTab] = useState<PreviewTab>('formatted');
  const [dispatchHistory, setDispatchHistory] = useState<ReportDispatchLogEntry[]>([]);

  // Save-as-new-template inline form state
  const [showSaveAsForm, setShowSaveAsForm] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState('');
  const [newTemplateDesc, setNewTemplateDesc] = useState('');
  const [statusMessage, setStatusMessage] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);
  useToast(statusMessage?.text, statusMessage?.kind === 'error' ? 'error' : 'success');
  const [copiedMode, setCopiedMode] = useState<string | null>(null);
  useToast(copiedMode ? 'Copied to clipboard' : null, 'success');

  const importInputRef = useRef<HTMLInputElement | null>(null);

  const allTemplates = useMemo(
    () => [...customTemplates, ...BUILT_IN_EMAIL_TEMPLATES],
    [customTemplates]
  );

  const activeTemplate = useMemo(
    () => allTemplates.find((t) => t.id === selectedTemplateId) ?? null,
    [allTemplates, selectedTemplateId]
  );

  const isEditingCustomTemplate = Boolean(activeTemplate && !activeTemplate.builtIn);

  const availableDates = useMemo(() => getAvailableReportDates(rows), [rows]);

  // Persist custom templates & history
  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadCustomEmailTemplates(), loadReportDispatchHistory()]).then(
      ([templates, history]) => {
        if (cancelled) return;
        setCustomTemplates(templates);
        setDispatchHistory(history);
        setStoreLoaded(true);
      }
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Scheduled sends are written by the server; look for new ones every minute.
  useEffect(() => {
    if (!storeLoaded) return;
    const timer = window.setInterval(() => {
      void loadReportDispatchHistory().then((history) => {
        setDispatchHistory((prev) => {
          const ids = new Set(prev.map((p) => p.id));
          const fresh = history.filter((h) => !ids.has(h.id));
          return fresh.length ? [...fresh, ...prev].sort((a, b) => b.dispatchedAt.localeCompare(a.dispatchedAt)).slice(0, 40) : prev;
        });
      });
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [storeLoaded]);

  useEffect(() => {
    if (!storeLoaded) return;
    void saveCustomEmailTemplates(customTemplates);
  }, [customTemplates, storeLoaded]);

  useEffect(() => {
    if (!storeLoaded) return;
    void saveReportDispatchHistory(dispatchHistory);
  }, [dispatchHistory, storeLoaded]);

  const showToast = (kind: 'ok' | 'error', text: string) => {
    setStatusMessage({ kind, text });
    window.setTimeout(() => {
      setStatusMessage((prev) => (prev?.text === text ? null : prev));
    }, 3200);
  };

  const parsedRecipients = useMemo(
    () => parseEmailList(recipientsInput),
    [recipientsInput]
  );
  const parsedCc = useMemo(() => parseEmailList(ccInput), [ccInput]);

  const invalidEmails = useMemo(() => {
    const all = [...parsedRecipients, ...parsedCc];
    return all.filter((e) => !isValidEmail(e));
  }, [parsedRecipients, parsedCc]);

  const effectiveDraft = useMemo<EmailReportTemplate>(
    () => ({
      ...draft,
      recipients: parsedRecipients,
      cc: parsedCc,
    }),
    [draft, parsedRecipients, parsedCc]
  );

  const report = useMemo(
    () => generateEmailReport(rows, config, effectiveDraft, dateFilter),
    [rows, config, effectiveDraft, dateFilter]
  );

  const handleSelectTemplate = (tpl: EmailReportTemplate) => {
    setSelectedTemplateId(tpl.id);
    setDraft(cloneTemplate(tpl));
    setRecipientsInput(tpl.recipients.join(', '));
    setCcInput(tpl.cc.join(', '));
    setShowSaveAsForm(false);
  };

  const handleResetToActiveTemplate = () => {
    if (!activeTemplate) return;
    handleSelectTemplate(activeTemplate);
    showToast('ok', `Reset builder to "${activeTemplate.name}".`);
  };

  const handleUpdateCurrentCustomTemplate = () => {
    if (!isEditingCustomTemplate || !activeTemplate) return;
    const trimmedName = effectiveDraft.name.trim();
    if (!trimmedName) {
      showToast('error', 'Template name cannot be empty.');
      return;
    }
    if (invalidEmails.length > 0) {
      showToast('error', `Invalid email address: ${invalidEmails[0]}`);
      return;
    }
    const updated: EmailReportTemplate = {
      ...cloneTemplate(effectiveDraft),
      id: activeTemplate.id,
      name: trimmedName,
      builtIn: false,
      createdAt: activeTemplate.createdAt,
      updatedAt: new Date().toISOString(),
    };
    setCustomTemplates((prev) =>
      prev.map((t) => (t.id === activeTemplate.id ? updated : t))
    );
    setDraft(cloneTemplate(updated));
    showToast('ok', `Saved changes to "${updated.name}".`);
  };

  const handleOpenSaveAsNew = () => {
    setNewTemplateName(
      activeTemplate?.builtIn ? `${effectiveDraft.name} (Custom)` : `${effectiveDraft.name} Copy`
    );
    setNewTemplateDesc(effectiveDraft.description);
    setShowSaveAsForm(true);
  };

  const handleConfirmSaveAsNew = () => {
    const trimmedName = newTemplateName.trim();
    if (!trimmedName) {
      showToast('error', 'Enter a name for the new template.');
      return;
    }
    if (invalidEmails.length > 0) {
      showToast('error', `Fix invalid email address before saving: ${invalidEmails[0]}`);
      return;
    }
    const now = new Date().toISOString();
    const created: EmailReportTemplate = {
      ...cloneTemplate(effectiveDraft),
      id: `tpl-custom-${Date.now().toString(36)}`,
      name: trimmedName,
      description:
        newTemplateDesc.trim() ||
        'Custom automated email report template for daily flag counts and high-risk returns.',
      builtIn: false,
      createdAt: now,
      updatedAt: now,
    };
    setCustomTemplates((prev) => [created, ...prev]);
    setSelectedTemplateId(created.id);
    setDraft(cloneTemplate(created));
    setShowSaveAsForm(false);
    showToast('ok', `Saved new template "${created.name}".`);
  };

  const handleDuplicateTemplate = (tpl: EmailReportTemplate) => {
    const now = new Date().toISOString();
    const copy: EmailReportTemplate = {
      ...cloneTemplate(tpl),
      id: `tpl-custom-${Date.now().toString(36)}`,
      name: `${tpl.name} (Copy)`,
      builtIn: false,
      createdAt: now,
      updatedAt: now,
    };
    setCustomTemplates((prev) => [copy, ...prev]);
    handleSelectTemplate(copy);
    showToast('ok', `Duplicated "${tpl.name}" as a custom template.`);
  };

  const handleDeleteCustomTemplate = (id: string) => {
    const target = customTemplates.find((t) => t.id === id);
    setCustomTemplates((prev) => prev.filter((t) => t.id !== id));
    if (selectedTemplateId === id) {
      handleSelectTemplate(BUILT_IN_EMAIL_TEMPLATES[0]);
    }
    if (target) {
      showToast('ok', `Deleted template "${target.name}".`);
    }
  };

  const appendDispatchLog = (
    deliveryAction: ReportDispatchLogEntry['deliveryAction'],
    mode: ReportDispatchLogEntry['mode'] = 'manual'
  ) => {
    const entry: ReportDispatchLogEntry = {
      id: `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      dispatchedAt: new Date().toISOString(),
      templateId: report.templateId,
      templateName: report.templateName,
      subject: report.subject,
      recipients:
        report.recipients,
      dailyFlagCount: report.summary.dailyFlagCount,
      highestRiskCount: report.summary.topRiskReturns.length,
      mode,
      deliveryAction,
    };
    setDispatchHistory((prev) => [entry, ...prev].slice(0, 40));
  };

  const handleCopyReport = async () => {
    const textToCopy =
      previewTab === 'html_source' ? report.htmlBody : report.plainText;
    try {
      if (!(await copyText(textToCopy, { silent: true }))) throw new Error('copy failed');
      setCopiedMode(previewTab);
      appendDispatchLog('copied');
      showToast(
        'ok',
        previewTab === 'html_source'
          ? 'HTML email source copied to clipboard.'
          : 'Formatted plain-text email copied to clipboard.'
      );
      window.setTimeout(() => setCopiedMode(null), 1800);
    } catch {
      showToast('error', 'Clipboard access unavailable in this browser context.');
    }
  };

  const handleDownloadEml = () => {
    const slug = report.summary.reportDate;
    triggerFileDownload(
      `fraud-daily-report-${slug}.eml`,
      report.emlContent,
      'message/rfc822;charset=utf-8'
    );
    appendDispatchLog('downloaded_eml');
    showToast('ok', `Downloaded fraud-daily-report-${slug}.eml.`);
  };

  const handleDownloadHtml = () => {
    const slug = report.summary.reportDate;
    triggerFileDownload(
      `fraud-daily-report-${slug}.html`,
      report.htmlBody,
      'text/html;charset=utf-8'
    );
    appendDispatchLog('downloaded_html');
    showToast('ok', `Downloaded fraud-daily-report-${slug}.html.`);
  };

  const handleRunReportNow = async () => {
    if (parsedRecipients.length === 0) {
      showToast('error', 'Add at least one recipient email address before running.');
      return;
    }
    if (invalidEmails.length > 0) {
      showToast('error', `Invalid recipient email: ${invalidEmails[0]}`);
      return;
    }
    const saved = customTemplates.find((t) => t.id === selectedTemplateId);
    if (!saved) {
      showToast('error', 'Save this report as a template first. The server sends only saved templates.');
      return;
    }
    // Make sure the server has the latest saved copy before it sends.
    await saveCustomEmailTemplates(customTemplates);
    const result = await sessionPost<{ entry?: ReportDispatchLogEntry; error?: string }>('/api/email-reports/send', { templateId: saved.id });
    const entry = result.data.entry;
    if (entry) setDispatchHistory((prev) => [entry, ...prev].slice(0, 40));
    if (result.ok && entry?.status === 'sent') {
      showToast('ok', `Email sent to ${entry.recipients.length} recipient${entry.recipients.length === 1 ? '' : 's'} (${entry.dailyFlagCount} flags).`);
    } else {
      showToast('error', `Email was NOT sent: ${entry?.error ?? result.data.error ?? 'unknown problem'}`);
    }
  };

  const handleExportTemplatesJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      templates: customTemplates.length > 0 ? customTemplates : [effectiveDraft],
    };
    triggerFileDownload(
      'fraud-email-report-templates.json',
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8'
    );
    showToast('ok', 'Exported report templates as JSON.');
  };

  const handleImportTemplatesJson = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result ?? '{}'));
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.templates)
            ? parsed.templates
            : [];
        const valid: EmailReportTemplate[] = [];
        const now = new Date().toISOString();
        for (const item of list) {
          if (
            item &&
            typeof item === 'object' &&
            typeof item.name === 'string' &&
            typeof item.subjectTemplate === 'string'
          ) {
            valid.push({
              ...cloneTemplate(BUILT_IN_EMAIL_TEMPLATES[0]),
              ...item,
              id: `tpl-import-${Date.now().toString(36)}-${valid.length}`,
              builtIn: false,
              createdAt: now,
              updatedAt: now,
              recipients: Array.isArray(item.recipients) ? item.recipients : [],
              cc: Array.isArray(item.cc) ? item.cc : [],
              includeSections: {
                ...BUILT_IN_EMAIL_TEMPLATES[0].includeSections,
                ...(item.includeSections ?? {}),
              },
              schedule: {
                ...BUILT_IN_EMAIL_TEMPLATES[0].schedule,
                ...(item.schedule ?? {}),
              },
            });
          }
        }
        if (valid.length === 0) {
          showToast('error', 'No valid report templates found in JSON file.');
          return;
        }
        setCustomTemplates((prev) => [...valid, ...prev]);
        handleSelectTemplate(valid[0]);
        showToast(
          'ok',
          `Imported ${valid.length} report template${valid.length === 1 ? '' : 's'}.`
        );
      } catch {
        showToast('error', 'Failed to parse template JSON file.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const toggleSection = (sectionId: EmailReportSectionId) => {
    setDraft((prev) => ({
      ...prev,
      includeSections: {
        ...prev.includeSections,
        [sectionId]: !prev.includeSections[sectionId],
      },
    }));
  };

  const insertSubjectToken = (token: string) => {
    setDraft((prev) => ({
      ...prev,
      subjectTemplate: prev.subjectTemplate.includes(token)
        ? prev.subjectTemplate
        : `${prev.subjectTemplate.trim()} ${token}`.trim(),
    }));
  };

  const { summary } = report;

  return (
    <div className="space-y-6">
      {/* Top Action & Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            Automated Email Report Generator
          </h2>
          <p className="text-xs text-neutral-400 mt-0.5">
            Summarize daily flag counts and highest-risk returns into reusable templates for automated dispatch.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopyReport}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copiedMode ? (
              <>
                <Check size={13} aria-hidden="true" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy size={13} aria-hidden="true" />
                <span>Copy Email</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadEml}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download size={13} aria-hidden="true" />
            <span>Download .eml</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadHtml}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileCode2 size={13} aria-hidden="true" />
            <span>Download .html</span>
          </button>

          <button
            type="button"
            onClick={handleRunReportNow}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play size={13} aria-hidden="true" />
            <span>Send report now</span>
          </button>
        </div>
      </div>

      {/* Inline Feedback Banner */}
      {statusMessage && (
        <div
          role="status"
          className={`px-4 py-2.5 text-xs rounded-md border flex items-center justify-between gap-3 ${
            statusMessage.kind === 'error'
              ? 'bg-red-950/40 border-red-900/70 text-red-200'
              : 'bg-neutral-950 border-neutral-700 text-neutral-100'
          }`}
        >
          <span>{statusMessage.text}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-neutral-400 hover:text-white text-xs whitespace-nowrap cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 4-Column Daily Flag Summary KPI Strip */}
      <section
        aria-label="Daily flag report metrics"
        className="grid grid-cols-2 lg:grid-cols-4 bg-neutral-950 border border-neutral-800 rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-neutral-800"
      >
        <div className="p-4">
          <div className="text-xs text-neutral-400">Daily Flag Count</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-white">
              {summary.dailyFlagCount}
            </span>
            <span className="text-xs font-mono tabular-nums text-neutral-400">
              / {summary.totalEvaluated} ({summary.flagRatePct}%)
            </span>
          </div>
          <div className="mt-1 text-xs text-neutral-500">
            {summary.criticalCount} Critical · {summary.highRiskCount} High ·{' '}
            {summary.suspiciousCount} Suspicious
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-neutral-400">Highest Risk Score</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold font-mono tabular-nums ${
                summary.highestRiskScore >= 70
                  ? 'text-red-400'
                  : summary.highestRiskScore >= 30
                    ? 'text-amber-400'
                    : 'text-white'
              }`}
            >
              {summary.highestRiskScore.toFixed(1)}
            </span>
            <span className="text-xs font-mono text-neutral-400">/ 100</span>
          </div>
          <div className="mt-1 text-xs text-neutral-500 font-mono">
            {summary.highestRiskRequestId
              ? `Peak case: ${summary.highestRiskRequestId}`
              : 'No evaluated cases'}
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-neutral-400">Denied / Manual Review</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-white">
              {summary.deniedCount}
            </span>
            <span className="text-xs font-mono tabular-nums text-neutral-400">
              denied · {summary.manualReviewCount} review
            </span>
          </div>
          <div className="mt-1 text-xs text-neutral-500">
            {summary.approvedCount} approved · {summary.topRiskReturns.length} in report table
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-neutral-400">Value at Risk</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-white">
            {formatMoney(summary.totalValueAtRisk)}
          </div>
          <div className="mt-1 text-xs text-neutral-500">
            {summary.giftCardAlertsCount} active gift card alert
            {summary.giftCardAlertsCount === 1 ? '' : 's'}
          </div>
        </div>
      </section>

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Templates Library + Report Builder */}
        <div className="lg:col-span-5 space-y-6">
          {/* Saved Templates Library */}
          <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Saved Report Templates ({allTemplates.length})
                </h3>
                <p className="text-xs text-neutral-400 mt-0.5">
                  {customTemplates.length} custom saved · {BUILT_IN_EMAIL_TEMPLATES.length} built-in
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  ref={importInputRef}
                  type="file"
                  accept="application/json"
                  onChange={handleImportTemplatesJson}
                  className="hidden"
                  aria-label="Import report templates JSON"
                />
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <Upload size={12} aria-hidden="true" />
                  <span>Import</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportTemplatesJson}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <Download size={12} aria-hidden="true" />
                  <span>Export</span>
                </button>
              </div>
            </div>

            <div className="divide-y divide-neutral-800 max-h-80 overflow-y-auto">
              {allTemplates.map((tpl) => {
                const isSelected = tpl.id === selectedTemplateId;
                return (
                  <div
                    key={tpl.id}
                    className={`px-5 py-3.5 transition-colors ${
                      isSelected ? 'bg-neutral-900/90' : 'hover:bg-neutral-900/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => handleSelectTemplate(tpl)}
                        className="text-left flex-1 min-w-0 cursor-pointer"
                      >
                        <div className="flex items-center gap-2">
                          <Bookmark
                            size={13}
                            className={
                              isSelected ? 'text-white shrink-0' : 'text-neutral-500 shrink-0'
                            }
                            aria-hidden="true"
                          />
                          <span
                            className={`text-sm font-medium truncate ${
                              isSelected ? 'text-white' : 'text-neutral-200'
                            }`}
                          >
                            {tpl.name}
                          </span>
                        </div>
                        <p className="text-xs text-neutral-400 mt-1 line-clamp-2">
                          {tpl.description}
                        </p>
                        <div className="mt-1.5 text-[11px] font-mono text-neutral-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span>{tpl.builtIn ? 'Built-in' : 'Custom Template'}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {tpl.schedule.enabled
                              ? `${formatCadenceLabel(tpl.schedule.cadence)} ${tpl.schedule.sendTimeUtc} UTC`
                              : 'Manual'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>Top {tpl.topRiskLimit}</span>
                          <span aria-hidden="true">·</span>
                          <span>Score ≥ {tpl.minRiskScore}</span>
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleDuplicateTemplate(tpl)}
                          title="Duplicate as custom template"
                          aria-label={`Duplicate ${tpl.name}`}
                          className="p-1.5 text-neutral-400 hover:text-white rounded hover:bg-neutral-800 cursor-pointer"
                        >
                          <Copy size={13} />
                        </button>
                        {!tpl.builtIn && (
                          <button
                            type="button"
                            onClick={() => handleDeleteCustomTemplate(tpl.id)}
                            title="Delete custom template"
                            aria-label={`Delete ${tpl.name}`}
                            className="p-1.5 text-neutral-400 hover:text-red-400 rounded hover:bg-neutral-800 cursor-pointer"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Report Builder & Automation Configuration */}
          <section className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800">
            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Report Configuration &amp; Template Builder
                </h3>
                <p className="text-xs text-neutral-400 mt-0.5">
                  Customize scope, recipients, sections, and save as a reusable template.
                </p>
              </div>
              <button
                type="button"
                onClick={handleResetToActiveTemplate}
                className="inline-flex items-center gap-1 text-xs text-neutral-400 hover:text-white whitespace-nowrap cursor-pointer"
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>Reset</span>
              </button>
            </div>

            {/* Template Name & Recipients */}
            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Report / Template Name
                </label>
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className="w-full h-9 px-3 text-sm bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Recipients (To)
                  </label>
                  <input
                    type="text"
                    value={recipientsInput}
                    onChange={(e) => setRecipientsInput(e.target.value)}
                    placeholder="fraud-ops@company.com"
                    className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    CC (optional)
                  </label>
                  <input
                    type="text"
                    value={ccInput}
                    onChange={(e) => setCcInput(e.target.value)}
                    placeholder="loss-prevention@company.com"
                    className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
              </div>

              {invalidEmails.length > 0 && (
                <p className="text-xs text-red-400">
                  Invalid email format detected: {invalidEmails.join(', ')}
                </p>
              )}

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Subject Line Template
                </label>
                <input
                  type="text"
                  value={draft.subjectTemplate}
                  onChange={(e) =>
                    setDraft({ ...draft, subjectTemplate: e.target.value })
                  }
                  className="w-full h-9 px-3 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-neutral-500">Insert token:</span>
                  {SUBJECT_TOKENS.map((t) => (
                    <button
                      key={t.token}
                      type="button"
                      onClick={() => insertSubjectToken(t.token)}
                      title={t.description}
                      className="px-2 py-0.5 text-[11px] font-mono text-neutral-300 bg-neutral-900 border border-neutral-800 rounded hover:bg-neutral-800 hover:text-white whitespace-nowrap cursor-pointer"
                    >
                      {t.token}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Scope & Highest Risk Filtering */}
            <div className="p-5 space-y-4">
              <div className="text-xs font-semibold text-white">
                Daily Scope &amp; Risk Thresholds
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Return Date Scope
                  </label>
                  <select
                    value={dateFilter}
                    onChange={(e) => setDateFilter(e.target.value)}
                    className="w-full h-9 px-2.5 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  >
                    <option value="all">All Dates ({rows.length})</option>
                    {availableDates.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Highest Risk Limit
                  </label>
                  <select
                    value={draft.topRiskLimit}
                    onChange={(e) =>
                      setDraft({ ...draft, topRiskLimit: Number(e.target.value) || 5 })
                    }
                    className="w-full h-9 px-2.5 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  >
                    <option value={3}>Top 3 returns</option>
                    <option value={5}>Top 5 returns</option>
                    <option value={8}>Top 8 returns</option>
                    <option value={10}>Top 10 returns</option>
                    <option value={15}>Top 15 returns</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Min Risk Score ({draft.minRiskScore})
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={draft.minRiskScore}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        minRiskScore: Math.max(
                          0,
                          Math.min(100, Number(e.target.value) || 0)
                        ),
                      })
                    }
                    className="w-full h-9 px-3 text-xs font-mono tabular-nums bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.flaggedOnly}
                  onChange={(e) =>
                    setDraft({ ...draft, flaggedOnly: e.target.checked })
                  }
                  className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                />
                <span>Include flagged returns only in Highest Risk table</span>
              </label>
            </div>

            {/* Included Report Sections */}
            <div className="p-5 space-y-3">
              <div className="text-xs font-semibold text-white">
                Included Email Sections
              </div>
              <div className="space-y-2.5">
                {REPORT_SECTION_META.map((sec) => (
                  <label
                    key={sec.id}
                    className="flex items-start gap-2.5 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(draft.includeSections[sec.id])}
                      onChange={() => toggleSection(sec.id)}
                      className="mt-0.5 h-4 w-4 rounded-xs border-neutral-700 accent-white shrink-0"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-medium text-neutral-200">
                        {sec.label}
                      </span>
                      <span className="block text-[11px] text-neutral-500">
                        {sec.description}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </div>

            {/* Intro & Footer Copy */}
            <div className="p-5 space-y-3">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Opening Summary Note
                </label>
                <textarea
                  rows={2}
                  value={draft.introNote}
                  onChange={(e) => setDraft({ ...draft, introNote: e.target.value })}
                  className="w-full p-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  Footer / Action Guidance
                </label>
                <textarea
                  rows={2}
                  value={draft.footerNote}
                  onChange={(e) => setDraft({ ...draft, footerNote: e.target.value })}
                  className="w-full p-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                />
              </div>
            </div>

            {/* Automation Schedule */}
            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Clock size={14} className="text-neutral-400" aria-hidden="true" />
                  <span className="text-xs font-semibold text-white">
                    Automated Dispatch Schedule
                  </span>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.schedule.enabled}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        schedule: { ...draft.schedule, enabled: e.target.checked },
                      })
                    }
                    className="h-4 w-4 rounded-xs border-neutral-700 accent-white"
                  />
                  <span>Enabled</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Cadence
                  </label>
                  <select
                    value={draft.schedule.cadence}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        schedule: {
                          ...draft.schedule,
                          cadence: e.target.value as ReportScheduleCadence,
                        },
                      })
                    }
                    className="w-full h-9 px-2.5 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  >
                    <option value="daily">Daily</option>
                    <option value="weekdays">Weekdays (Mon–Fri)</option>
                    <option value="weekly">Weekly (Mondays)</option>
                    <option value="manual">Manual Only</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Send Time (UTC)
                  </label>
                  <input
                    type="time"
                    value={draft.schedule.sendTimeUtc}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        schedule: { ...draft.schedule, sendTimeUtc: e.target.value },
                      })
                    }
                    className="w-full h-9 px-2.5 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-400 mb-1">
                    Timezone Label
                  </label>
                  <select
                    value={draft.schedule.timezone}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        schedule: { ...draft.schedule, timezone: e.target.value },
                      })
                    }
                    className="w-full h-9 px-2.5 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                  >
                    <option value="UTC">UTC</option>
                    <option value="America/New_York">America/New_York</option>
                    <option value="America/Chicago">America/Chicago</option>
                    <option value="America/Los_Angeles">America/Los_Angeles</option>
                    <option value="Europe/London">Europe/London</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Template Save Actions */}
            <div className="p-5 space-y-3">
              {showSaveAsForm ? (
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-neutral-400 mb-1">
                      New Template Name
                    </label>
                    <input
                      type="text"
                      value={newTemplateName}
                      onChange={(e) => setNewTemplateName(e.target.value)}
                      placeholder="e.g. Weekend High-Value Fraud Watch"
                      className="w-full h-9 px-3 text-sm bg-black text-neutral-100 border border-neutral-700 rounded-md focus:border-white focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-400 mb-1">
                      Template Description
                    </label>
                    <input
                      type="text"
                      value={newTemplateDesc}
                      onChange={(e) => setNewTemplateDesc(e.target.value)}
                      placeholder="Short summary of when to use this report template"
                      className="w-full h-9 px-3 text-xs bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleConfirmSaveAsNew}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
                    >
                      <Save size={13} aria-hidden="true" />
                      <span>Save Template</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowSaveAsForm(false)}
                      className="px-3 py-2 text-xs font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 whitespace-nowrap cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleOpenSaveAsNew}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
                  >
                    <Plus size={13} aria-hidden="true" />
                    <span>Save as New Template</span>
                  </button>

                  {isEditingCustomTemplate && (
                    <button
                      type="button"
                      onClick={handleUpdateCurrentCustomTemplate}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-md hover:bg-neutral-800 hover:text-white whitespace-nowrap cursor-pointer"
                    >
                      <Save size={13} aria-hidden="true" />
                      <span>Update Template</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Right Column: Live Email Preview & Automated Run Log */}
        <div className="lg:col-span-7 space-y-6">
          {/* Live Email Preview Surface */}
          <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
            {/* Preview Toolbar */}
            <div className="px-5 py-3.5 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Mail size={15} className="text-neutral-300 shrink-0" aria-hidden="true" />
                <span className="text-sm font-semibold text-white">
                  Live Email Report Preview
                </span>
              </div>

              <div
                role="tablist"
                aria-label="Email output format"
                className="flex items-center gap-1 p-1 bg-black border border-neutral-800 rounded-md"
              >
                {(
                  [
                    { id: 'formatted', label: 'Formatted Email', icon: Mail },
                    { id: 'plain_text', label: 'Plain Text', icon: FileText },
                    { id: 'html_source', label: 'HTML Source', icon: FileCode2 },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  const active = previewTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setPreviewTab(t.id)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-white text-black'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      <Icon size={12} aria-hidden="true" />
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Email Envelope Header */}
            <div className="px-5 py-4 border-b border-neutral-800 bg-black/40 space-y-1.5 text-xs">
              <div className="grid grid-cols-[72px_1fr] gap-2">
                <span className="text-neutral-500">From</span>
                <span className="font-mono text-neutral-300">
                  Returns Fraud Agent &lt;noreply@returnsfraud.local&gt;
                </span>
              </div>
              <div className="grid grid-cols-[72px_1fr] gap-2">
                <span className="text-neutral-500">To</span>
                <span className="font-mono text-neutral-200 break-all">
                  {report.recipients.length > 0
                    ? report.recipients.join(', ')
                    : 'No recipients entered'}
                </span>
              </div>
              {report.cc.length > 0 && (
                <div className="grid grid-cols-[72px_1fr] gap-2">
                  <span className="text-neutral-500">CC</span>
                  <span className="font-mono text-neutral-400 break-all">
                    {report.cc.join(', ')}
                  </span>
                </div>
              )}
              <div className="grid grid-cols-[72px_1fr] gap-2">
                <span className="text-neutral-500">Subject</span>
                <span className="font-semibold text-white">{report.subject}</span>
              </div>
              <div className="grid grid-cols-[72px_1fr] gap-2">
                <span className="text-neutral-500">Schedule</span>
                <span className="font-mono text-neutral-400">
                  {effectiveDraft.schedule.enabled
                    ? `${formatCadenceLabel(effectiveDraft.schedule.cadence)} at ${effectiveDraft.schedule.sendTimeUtc} ${effectiveDraft.schedule.timezone}`
                    : 'Manual generation only'}
                  {' · '}
                  Template: {effectiveDraft.name}
                </span>
              </div>
            </div>

            {/* Tab 1: Formatted Email Body */}
            {previewTab === 'formatted' && (
              <div className="p-6 space-y-6 text-sm text-neutral-200">
                {effectiveDraft.introNote.trim() && (
                  <p className="text-sm text-neutral-300 leading-relaxed">
                    {effectiveDraft.introNote.trim()}
                  </p>
                )}

                {effectiveDraft.includeSections.executive_kpis && (
                  <div className="space-y-3">
                    <h4 className="text-xs font-semibold text-white">
                      Executive Daily Flag Summary · {summary.reportDate}
                    </h4>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-3 border-y border-neutral-800">
                      <div>
                        <div className="text-[11px] text-neutral-500">Daily Flag Count</div>
                        <div className="text-lg font-bold font-mono tabular-nums text-white mt-0.5">
                          {summary.dailyFlagCount}
                        </div>
                        <div className="text-[11px] text-neutral-400 font-mono tabular-nums">
                          {summary.flagRatePct}% of {summary.totalEvaluated}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-neutral-500">Critical / High</div>
                        <div className="text-lg font-bold font-mono tabular-nums text-red-400 mt-0.5">
                          {summary.criticalCount} / {summary.highRiskCount}
                        </div>
                        <div className="text-[11px] text-neutral-400 font-mono tabular-nums">
                          {summary.suspiciousCount} suspicious
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-neutral-500">Denied / Review</div>
                        <div className="text-lg font-bold font-mono tabular-nums text-white mt-0.5">
                          {summary.deniedCount} / {summary.manualReviewCount}
                        </div>
                        <div className="text-[11px] text-neutral-400 font-mono tabular-nums">
                          {summary.approvedCount} approved
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-neutral-500">Value at Risk</div>
                        <div className="text-lg font-bold font-mono tabular-nums text-white mt-0.5">
                          {formatMoney(summary.totalValueAtRisk)}
                        </div>
                        <div className="text-[11px] text-neutral-400 font-mono tabular-nums">
                          Peak {summary.highestRiskScore.toFixed(1)}/100
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {effectiveDraft.includeSections.daily_flag_breakdown && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-white">
                        Daily Flag Count Breakdown by Date
                      </h4>
                      <span className="text-[11px] font-mono text-neutral-500">
                        {summary.dailyTrend.length} day
                        {summary.dailyTrend.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    {summary.dailyTrend.length === 0 ? (
                      <p className="text-xs text-neutral-500">
                        No evaluated returns in the selected scope.
                      </p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="border-b border-neutral-800 text-neutral-400">
                              <th className="py-2 text-left font-medium">Return Date</th>
                              <th className="py-2 text-right font-medium">Flagged / Total</th>
                              <th className="py-2 text-right font-medium">Critical</th>
                              <th className="py-2 text-right font-medium">Denied</th>
                              <th className="py-2 text-right font-medium">Value at Risk</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-neutral-800/70 font-mono tabular-nums">
                            {summary.dailyTrend.map((day) => (
                              <tr key={day.date} className="hover:bg-neutral-900/50">
                                <td className="py-2 text-neutral-200">{day.date}</td>
                                <td className="py-2 text-right font-semibold text-red-400">
                                  {day.flagged} / {day.total}
                                </td>
                                <td className="py-2 text-right text-neutral-300">
                                  {day.critical}
                                </td>
                                <td className="py-2 text-right text-neutral-300">
                                  {day.denied}
                                </td>
                                <td className="py-2 text-right text-neutral-200">
                                  {formatMoney(day.valueAtRisk)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {effectiveDraft.includeSections.highest_risk_returns && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-white">
                        Highest Risk Returns (Top {effectiveDraft.topRiskLimit} · Score ≥{' '}
                        {effectiveDraft.minRiskScore})
                      </h4>
                      <span className="text-[11px] text-neutral-500">
                        Click any Return ID to open in Review Queue
                      </span>
                    </div>

                    {summary.topRiskReturns.length === 0 ? (
                      <p className="text-xs text-neutral-500 py-2">
                        No returns matched the minimum risk score ({effectiveDraft.minRiskScore})
                        {effectiveDraft.flaggedOnly ? ' with flagged-only enabled.' : '.'}
                      </p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="border-b border-neutral-800 text-neutral-400">
                              <th className="py-2 pr-3 text-left font-medium">Return / Customer</th>
                              <th className="py-2 px-3 text-left font-medium">Top Risk Signals</th>
                              <th className="py-2 px-3 text-right font-medium">Score</th>
                              <th className="py-2 px-3 text-right font-medium">Value</th>
                              <th className="py-2 pl-3 text-right font-medium">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-neutral-800/70">
                            {summary.topRiskReturns.map((row) => {
                              const d = row.decision;
                              const r = row.request;
                              const topSigs = [...d.signals]
                                .sort((a, b) => b.points - a.points)
                                .slice(0, 2);
                              return (
                                <tr key={d.request_id} className="hover:bg-neutral-900/50">
                                  <td className="py-2.5 pr-3 align-top">
                                    <button
                                      type="button"
                                      onClick={() => onInspectInQueue(d.request_id)}
                                      className="inline-flex items-center gap-1 font-mono font-semibold text-white hover:underline cursor-pointer"
                                    >
                                      <span>{d.request_id}</span>
                                      <ArrowUpRight size={11} aria-hidden="true" />
                                    </button>
                                    <div className="text-[11px] text-neutral-400 truncate max-w-[180px]">
                                      {r.customer.email}
                                    </div>
                                    <div className="text-[11px] font-mono text-neutral-500">
                                      {extractDateOnly(r.return_date)} · {d.reason_code.code}
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-3 align-top text-neutral-300">
                                    {topSigs.length > 0 ? (
                                      <div className="space-y-0.5">
                                        {topSigs.map((s) => (
                                          <div key={s.name} className="text-xs">
                                            <span>{SIGNAL_METADATA[s.name]?.label ?? s.name}</span>
                                            <span className="font-mono text-neutral-500 ml-1">
                                              (+{s.points})
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    ) : (
                                      <span className="text-neutral-500">No signals</span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3 align-top text-right font-mono font-bold tabular-nums text-red-400">
                                    {d.risk_score.toFixed(1)}
                                  </td>
                                  <td className="py-2.5 px-3 align-top text-right font-mono tabular-nums text-neutral-100">
                                    {formatMoney(d.total_value)}
                                  </td>
                                  <td className="py-2.5 pl-3 align-top text-right font-medium text-neutral-200 whitespace-nowrap">
                                    {d.action === 'deny'
                                      ? 'Deny'
                                      : d.action === 'manual_review'
                                        ? 'Review'
                                        : 'Approve'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {effectiveDraft.includeSections.signal_drivers &&
                  summary.topSignals.length > 0 && (
                    <div className="space-y-2.5">
                      <h4 className="text-xs font-semibold text-white">
                        Top Triggered Fraud Signals
                      </h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-xs">
                        {summary.topSignals.map((sig) => (
                          <div
                            key={sig.signal}
                            className="flex items-center justify-between py-1 border-b border-neutral-800/60"
                          >
                            <span className="text-neutral-300 truncate pr-2">
                              {sig.label}
                            </span>
                            <span className="font-mono tabular-nums text-neutral-400 shrink-0">
                              {sig.count}x · {sig.totalPoints} pts
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                {effectiveDraft.includeSections.gift_card_alerts &&
                  summary.giftCardAlerts.length > 0 && (
                    <div className="space-y-2.5">
                      <h4 className="text-xs font-semibold text-white">
                        Active Gift Card &amp; POS Fraud Alerts ({summary.giftCardAlerts.length})
                      </h4>
                      <div className="divide-y divide-neutral-800 border-y border-neutral-800">
                        {summary.giftCardAlerts.map((row) => {
                          const alert = row.decision.gift_card_fraud_alert!;
                          return (
                            <div key={row.decision.request_id} className="py-2.5 space-y-1">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                                <button
                                  type="button"
                                  onClick={() => onInspectInQueue(row.decision.request_id)}
                                  className="text-red-400 font-semibold hover:underline cursor-pointer"
                                >
                                  {row.decision.request_id} · {alert.alert_code} · Card{' '}
                                  {alert.card_id ?? 'N/A'}
                                </button>
                                <span className="text-neutral-300 tabular-nums">
                                  Loaded {formatMoney(alert.loaded_amount ?? 0)} / Spent{' '}
                                  {formatMoney(alert.spent_amount ?? 0)}
                                </span>
                              </div>
                              <p className="text-xs text-neutral-400">{alert.summary}</p>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                {effectiveDraft.includeSections.team_routing_summary && (
                  <div className="space-y-1.5 pt-2 border-t border-neutral-800 text-xs">
                    <h4 className="font-semibold text-white">Team Escalation Routing</h4>
                    <div className="text-neutral-300">
                      <span className="text-neutral-500">Fraud Operations: </span>
                      <span className="font-mono tabular-nums text-white">
                        {summary.teamRouting.fraudOperationsCount} alert(s)
                      </span>
                      <span className="text-neutral-500">
                        {' '}
                        · {summary.teamRouting.foRecipients.join(', ') || 'Unconfigured'}
                      </span>
                    </div>
                    <div className="text-neutral-300">
                      <span className="text-neutral-500">Customer Service: </span>
                      <span className="font-mono tabular-nums text-white">
                        {summary.teamRouting.customerServiceCount} alert(s)
                      </span>
                      <span className="text-neutral-500">
                        {' '}
                        · {summary.teamRouting.csRecipients.join(', ') || 'Unconfigured'}
                      </span>
                    </div>
                  </div>
                )}

                {effectiveDraft.footerNote.trim() && (
                  <p className="pt-4 border-t border-neutral-800 text-xs text-neutral-500 leading-relaxed">
                    {effectiveDraft.footerNote.trim()}
                  </p>
                )}
              </div>
            )}

            {/* Tab 2: Plain Text Output */}
            {previewTab === 'plain_text' && (
              <div className="p-5">
                <pre className="p-4 bg-black border border-neutral-800 rounded-md text-xs font-mono text-neutral-200 whitespace-pre-wrap overflow-x-auto max-h-[640px] overflow-y-auto leading-relaxed">
                  {report.plainText}
                </pre>
              </div>
            )}

            {/* Tab 3: HTML Source Output */}
            {previewTab === 'html_source' && (
              <div className="p-5">
                <pre className="p-4 bg-black border border-neutral-800 rounded-md text-xs font-mono text-neutral-300 whitespace-pre-wrap overflow-x-auto max-h-[640px] overflow-y-auto leading-relaxed">
                  {report.htmlBody}
                </pre>
              </div>
            )}
          </section>

          {/* Automated Report Run History */}
          <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-800 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Recent Automated Report Runs ({dispatchHistory.length})
                </h3>
                <p className="text-xs text-neutral-400 mt-0.5">
                  Log of generated, copied, and exported daily email digests.
                </p>
              </div>
              {dispatchHistory.length > 0 && (
                <button
                  type="button"
                  onClick={() => setDispatchHistory([])}
                  className="text-xs text-neutral-400 hover:text-white whitespace-nowrap cursor-pointer"
                >
                  Clear Log
                </button>
              )}
            </div>

            {dispatchHistory.length === 0 ? (
              <div className="px-5 py-6 text-xs text-neutral-500">
                No email reports have been generated yet. Click &ldquo;Generate &amp; Run
                Report&rdquo; or download an .eml / .html digest to record a run.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-neutral-800 text-neutral-400">
                      <th className="px-5 py-2.5 text-left font-medium">Timestamp</th>
                      <th className="px-3 py-2.5 text-left font-medium">Template / Recipients</th>
                      <th className="px-3 py-2.5 text-right font-medium">Flags</th>
                      <th className="px-3 py-2.5 text-right font-medium">Top Risks</th>
                      <th className="px-5 py-2.5 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-800/70">
                    {dispatchHistory.slice(0, 10).map((run) => (
                      <tr key={run.id} className="hover:bg-neutral-900/40">
                        <td className="px-5 py-2.5 font-mono tabular-nums text-neutral-400 whitespace-nowrap">
                          {formatTimestampShort(run.dispatchedAt)}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-neutral-200 truncate max-w-[260px]">
                            {run.templateName}
                          </div>
                          <div className="text-[11px] font-mono text-neutral-500 truncate max-w-[260px]">
                            {run.recipients.join(', ')}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-red-400 font-semibold">
                          {run.dailyFlagCount}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-neutral-200">
                          {run.highestRiskCount}
                        </td>
                        <td className="px-5 py-2.5 text-right font-mono text-neutral-400 whitespace-nowrap">
                          {run.status === 'sent'
                            ? run.mode === 'scheduled' ? 'Sent (scheduled)' : 'Sent'
                            : run.status === 'failed'
                              ? `Failed${run.error ? `: ${run.error}` : ''}`
                              : run.deliveryAction === 'generated'
                            ? run.mode === 'scheduled_preview'
                              ? 'Scheduled Run'
                              : 'Generated'
                            : run.deliveryAction === 'copied'
                              ? 'Copied'
                              : run.deliveryAction === 'downloaded_eml'
                                ? 'Exported .eml'
                                : 'Exported .html'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
