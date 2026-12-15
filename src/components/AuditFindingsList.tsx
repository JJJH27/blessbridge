import { AlertOctagon, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type { AuditReport, AuditSeverity } from '../types/blockchain';

const SEVERITY_META: Record<
  AuditSeverity,
  { label: string; colorClass: string; Icon: typeof CheckCircle2 }
> = {
  critical: { label: 'Crítico', colorClass: 'text-[#B42318]', Icon: AlertOctagon },
  high: { label: 'Alto', colorClass: 'text-[#B42318]', Icon: AlertTriangle },
  medium: { label: 'Medio', colorClass: 'text-[#B4690E]', Icon: AlertTriangle },
  info: { label: 'Informativo', colorClass: 'text-[#6B4226]', Icon: Info },
  pass: { label: 'Aprobado', colorClass: 'text-[#1E6B45]', Icon: CheckCircle2 },
};

export function AuditFindingsList({
  report,
  compact = false,
}: {
  report: AuditReport;
  compact?: boolean;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E8DFD3] text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[#6E5849] tabular-nums">
          <span className="font-semibold text-[#B42318]">
            {report.summary.critical} Críticos
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-semibold text-[#B42318]">
            {report.summary.high} Altos
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-semibold text-[#B4690E]">
            {report.summary.medium} Medios
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-semibold text-[#1E6B45]">
            {report.summary.pass} Aprobados
          </span>
        </div>
        <span className="text-xs text-[#6E5849] font-mono tabular-nums">
          {new Date(report.timestamp).toLocaleTimeString('es-ES')}
        </span>
      </div>

      {report.findings.length === 0 ? (
        <p className="text-sm text-[#6E5849]">
          Sin hallazgos registrados. Ejecuta un análisis para inspeccionar el código o contrato.
        </p>
      ) : (
        <ul className="divide-y divide-[#EDE4D8]">
          {report.findings.map((finding) => {
            const meta = SEVERITY_META[finding.severity];
            const Icon = meta.Icon;
            return (
              <li key={finding.id} className={compact ? 'py-3' : 'py-4'}>
                <div className="flex items-start gap-3">
                  <Icon className={`h-5 w-5 shrink-0 mt-0.5 ${meta.colorClass}`} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-base font-semibold text-[#2C1B12]">{finding.title}</p>
                      <span className={`text-xs font-semibold ${meta.colorClass} whitespace-nowrap`}>
                        {meta.label} · {finding.category}
                        {finding.line ? ` · Línea ${finding.line}` : ''}
                      </span>
                    </div>
                    <p className="text-sm text-[#6E5849] leading-relaxed">{finding.description}</p>
                    {!compact && (
                      <p className="text-sm text-[#4D2E1A]">
                        <span className="font-semibold">Recomendación:</span>{' '}
                        {finding.recommendation}
                      </p>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
