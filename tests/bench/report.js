// Injected into each benchmark's index.html by tests/bench/server.py.
// Starts the suite and posts its final score to /__ewe/result.
(function () {
  const suite = document.currentScript.dataset.suite;
  const post = data =>
    fetch("/__ewe/result", { method: "POST", body: JSON.stringify({ suite, ...data }) });
  const text = sel => document.querySelector(sel)?.textContent?.trim() ?? null;
  addEventListener("error", e => post({ error: String(e.message || e) }));
  if (suite === "speedometer") {
    // #summary always contains the (hidden) invalid-score text; its class says which path ran
    addEventListener("SpeedometerDone", () =>
      post({ score: text("#result-number"), delta: text("#confidence-number"),
             valid: document.getElementById("summary")?.className === "valid" }));
  } else if (suite === "jetstream") {
    addEventListener("JetStreamDone", () =>
      post({ score: text("#result-summary .score") || text("#result-summary"), detail: text("#result-summary") }));
  } else if (suite === "motionmark") {
    addEventListener("load", () =>
      setTimeout(() => {
        const bc = globalThis.benchmarkController;
        const show = bc.showResults.bind(bc);
        bc.showResults = function () {
          show();
          const c = this.runnerClient.scoreCalculator;
          post({ score: c.score, low: c.scoreLowerBound, high: c.scoreUpperBound, fps: c.targetFrameRate });
        };
        bc.startBenchmark();
      }, 1500));
  }
})();
