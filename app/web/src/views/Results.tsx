// Results view: the validation tables (regression, classification, hypothesis tests) and the figures. All of it
// comes from the 2022-2023 validation split; the test set is never read.
import { ExternalLink } from "lucide-react";
import { useMemo } from "react";
import { figureUrl } from "../api";
import { DASH, frac, modelName, pct, pvalue, signed, signedPercent } from "../format";
import type { ResultsSection } from "../types";

/**
 * Validation regression table: MAE of the predicted |move| per model, and how each compares with the baseline
 * B0. `lowest` tags the model with the smallest MAE. Model ids here are lowercase ("b0") as in the validation
 * tables, and B0's own "vs B0" cell is a dash because a comparison with itself says nothing.
 */
function Regression({ results }: { results: ResultsSection }) {
  const rows = results.regression;
  const lowest = useMemo(() => {
    let best: string | null = null;
    let min = Infinity;
    for (const r of rows) {
      if (r.mae !== null && r.mae < min) {
        min = r.mae;
        best = r.model;
      }
    }
    return best;
  }, [rows]);
  return (
    <section className="panel panel-regression" aria-labelledby="h-reg">
      <h2 id="h-reg">Regression: size of the move</h2>
      {rows.length === 0 ? (
        <p className="empty">No regression table.</p>
      ) : (
        <div className="scroll">
          <table className="stack cols-4">
            <caption className="sr-only">Validation regression results, mean absolute error of |move|</caption>
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col" className="c-feature">Feature set</th>
                <th scope="col" className="num">MAE</th>
                <th scope="col" className="num">vs B0</th>
                <th scope="col" className="num">Beats B0</th>
                <th scope="col" className="num">Paired-t p</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.model}>
                  <th scope="row" className="lead half mono">
                    {modelName(r.model)}
                    {r.model === lowest && <span className="tag">lowest</span>}
                  </th>
                  <td className="lead half muted c-feature" data-label="Feature set">{r.feature_set}</td>
                  <td className="num" data-label="MAE">{pct(r.mae, 2)}</td>
                  <td className="num" data-label="vs B0">{r.model === "b0" ? DASH : signedPercent(r.pct_mae_vs_b0)}</td>
                  <td className="num" data-label="Beats B0">{pct(r.share_beats_b0, 0)}</td>
                  <td className="num" data-label="Paired-t p">{pvalue(r.t_p)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Validation classification table: does the model flag a big move? Scores are fractions with three decimals, not percents. */
function Classification({ results }: { results: ResultsSection }) {
  const rows = results.classification;
  return (
    <section className="panel panel-classification" aria-labelledby="h-clf">
      <h2 id="h-clf">Classification: big move or not</h2>
      {rows.length === 0 ? (
        <p className="empty">No classification table.</p>
      ) : (
        <div className="scroll">
          <table className="stack cols-5">
            <caption className="sr-only">Validation classification results</caption>
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col" className="num">Accuracy</th>
                <th scope="col" className="num">Precision</th>
                <th scope="col" className="num">Recall</th>
                <th scope="col" className="num">F1</th>
                <th scope="col" className="num">ROC AUC</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.model}>
                  <th scope="row" className="lead mono">{modelName(r.model)}</th>
                  <td className="num" data-label="Accuracy">{frac(r.accuracy)}</td>
                  <td className="num" data-label="Precision">{frac(r.precision)}</td>
                  <td className="num" data-label="Recall">{frac(r.recall)}</td>
                  <td className="num" data-label="F1">{frac(r.f1)}</td>
                  <td className="num" data-label="ROC AUC">{frac(r.roc_auc)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * Hypothesis tests on the validation split, collapsed by default. The summary names the smallest Holm-adjusted
 * p-value (Holm corrects for the number of tests run). The distinct `note`s the tests carry are shown once
 * under the table instead of on every row.
 */
function Tests({ results }: { results: ResultsSection }) {
  const rows = results.tests;
  const notes = [...new Set(rows.map((t) => t.note).filter((n): n is string => !!n))];
  let smallest: { p: number; family: string } | null = null;
  for (const t of rows) {
    if (t.p_holm !== null && (smallest === null || t.p_holm < smallest.p)) smallest = { p: t.p_holm, family: t.family };
  }
  return (
    <section className="panel panel-tests" aria-labelledby="h-tests">
      <details>
        <summary>
          <h2 id="h-tests">Hypothesis tests</h2>
          <span className="muted"> {rows.length} tests</span>
          {smallest && (
            <span className="muted tests-headline">
              {" "}
              smallest Holm p <span className="mono">{pvalue(smallest.p)}</span> ({smallest.family})
            </span>
          )}
        </summary>
        {rows.length === 0 ? (
          <p className="empty">No tests recorded.</p>
        ) : (
          <>
            <div className="scroll">
              <table className="stack cols-4 tests-table">
                <caption className="sr-only">Hypothesis tests on validation, with Holm-adjusted p-values</caption>
                <thead>
                  <tr>
                    <th scope="col">Family</th>
                    <th scope="col">Comparison</th>
                    <th scope="col">Test</th>
                    <th scope="col" className="num">p</th>
                    <th scope="col" className="num">Holm p</th>
                    <th scope="col" className="num">Effect</th>
                    <th scope="col" className="c-measure">Measure</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t, i) => (
                    <tr key={`${t.family}-${t.comparison}-${t.test}-${i}`}>
                      <th scope="row" className="lead half mono">{t.family}</th>
                      <td className="lead half" data-label="Comparison">{t.comparison}</td>
                      <td className="lead muted" data-label="Test">{t.test}</td>
                      <td className="num" data-label="p">{pvalue(t.p_value)}</td>
                      <td className="num" data-label="Holm p">{pvalue(t.p_holm)}</td>
                      <td className="num effect" data-label="Effect">{signed(t.effect_size)}</td>
                      <td className="muted c-measure" data-label="Measure">
                        {t.effect_size_name ? t.effect_size_name.replace(/_/g, " ") : DASH}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {notes.map((n) => (
              <p className="muted note" key={n}>{n}</p>
            ))}
          </>
        )}
      </details>
    </section>
  );
}

/**
 * Gallery of the validation figures; each opens the full PNG in a new tab. The images are lazy: every view stays
 * mounted while hidden, and browsers hold back a lazy image inside a hidden view, so the PNGs are fetched only
 * once this tab is opened.
 */
function Figures({ results, source }: { results: ResultsSection; source: "live" | "static" }) {
  return (
    <section className="panel panel-figures" aria-labelledby="h-fig">
      <h2 id="h-fig">Figures</h2>
      {results.figures.length === 0 ? (
        <p className="empty">No figures.</p>
      ) : (
        <div className="scroll">
          <div className="gallery">
            {results.figures.map((f) => {
              const url = figureUrl(source, f.name, f.file);
              return (
                <figure key={f.name}>
                  <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`${f.title} (opens the PNG in a new tab)`}>
                    <img src={url} alt={f.title} loading="lazy" decoding="async" />
                  </a>
                  <figcaption>
                    {f.title}
                    <ExternalLink aria-hidden="true" size={13} strokeWidth={1.75} />
                  </figcaption>
                </figure>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * The Results view. The lede repeats the split ("Validation, 2022-2023"; the API's `results.split` says the same
 * but is not used) and shows `n` from the first table that has one.
 */
export function Results({ results, source }: { results: ResultsSection; source: "live" | "static" }) {
  const n = results.regression[0]?.n ?? results.classification[0]?.n ?? null;
  return (
    <>
      <p className="view-lede panel-lede">
        Validation, 2022-2023 {n !== null && <>(n = {n})</>}. The test set is not read here.
      </p>
      <div className="results-tables">
        <Regression results={results} />
        <Classification results={results} />
        <Tests results={results} />
      </div>
      <Figures results={results} source={source} />
    </>
  );
}
