import { useState } from "react";
import { toast } from "sonner";
import { invoke } from "./api";
import { allocationsFor } from "./allocation";
import { blank } from "./Edit";
import {
  sameDraft,
  toDraft,
  type Draft,
  type ResearchDraft,
  type Strategy,
  strategyOf,
  strategyLabels,
  type Experiment,
  type Portfolio,
} from "./types";

function fresh(strategy: Strategy = "reversal"): ResearchDraft {
  if (strategy === "reversal") return toDraft(blank());
  const { name, capital, years } = blank();
  return { name, capital, years, members: [], allocations: {}, mode: "full" };
}

type Study = {
  draft: ResearchDraft;
  alternate?: ResearchDraft;
  experiment: Experiment | null;
  expanded: boolean;
  failure?: string;
  running?: boolean;
};

export function useResearch(show: () => void) {
  const [study, setStudy] = useState<Study>(() => ({
    draft: fresh(),
    experiment: null,
    expanded: true,
  }));
  const [pending, setPending] = useState<Study>();
  const [jobs, setJobs] = useState(0);
  const [revision, setRevision] = useState(0);
  const [session, setSession] = useState(0);
  const { draft, experiment, running = false } = study;
  function replace(next: Study) {
    setStudy(next);
    setSession((id) => id + 1);
    setPending(undefined);
    show();
  }
  function request(next: Study) {
    if (
      !sameDraft(
        draft,
        experiment?.report.portfolio ?? fresh(strategyOf(draft)),
      )
    )
      setPending(next);
    else replace(next);
  }
  function configure(value: ResearchDraft) {
    const alternate =
      strategyOf(draft) === strategyOf(value) ? study.alternate : draft;
    setStudy({ ...study, draft: value, alternate, failure: undefined });
  }
  function switchStrategy() {
    const { name, capital, members, years } = draft;
    const common = { name, capital, members, years };
    const previous = study.alternate;
    if ("allocations" in draft) {
      const { cap, filters, giveback } =
        previous && "cap" in previous ? previous : blank();
      configure({ ...common, cap, filters, giveback });
    } else {
      const saved =
        previous && "allocations" in previous ? previous : undefined;
      configure({
        ...common,
        mode: saved?.mode ?? "full",
        allocations: allocationsFor(members, saved?.allocations ?? {}),
      });
    }
  }
  async function run() {
    if (running) return;
    const submitted = { ...study, running: true, failure: undefined };
    setStudy(submitted);
    setJobs((n) => n + 1);
    const input = {
      ...draft,
      name:
        draft.name.trim() ||
        strategyLabels[strategyOf(draft)] +
          " · " +
          draft.members.length +
          " 只标的",
    };
    try {
      const saved = await invoke<Experiment>("run_experiment", {
        draft: input,
      });
      // Only the editor that submitted this request may adopt its result.
      setStudy((current) =>
        current.draft === submitted.draft
          ? {
              ...current,
              running: false,
              draft: toDraft(saved.report.portfolio),
              experiment: saved,
              expanded: false,
            }
          : current,
      );
      setRevision((n) => n + 1);
      const title = "实验 #" + saved.id + " 已保存";
      const covered = Object.keys(saved.report.bars).length;
      if (covered < input.members.length)
        toast.warning(title, {
          description:
            "行情不全，" +
            covered +
            " / " +
            input.members.length +
            " 只参与回测",
        });
      else toast.success(title);
    } catch (e) {
      setStudy((current) =>
        current.draft === submitted.draft
          ? { ...current, running: false, failure: String(e) }
          : current,
      );
      toast.error("回测未完成", { description: input.name });
    } finally {
      setJobs((n) => n - 1);
    }
  }
  return {
    draft,
    experiment,
    expanded: study.expanded || !experiment,
    edit: (expanded: boolean) =>
      setStudy((current) => ({ ...current, expanded })),
    session,
    revision,
    configure,
    switchStrategy,
    run,
    running,
    busy: jobs > 0,
    syncExperiment(id: number, name: string | null) {
      setStudy((current) =>
        current.experiment?.id === id
          ? {
              ...current,
              experiment:
                name === null ? null : { ...current.experiment, name },
            }
          : current,
      );
    },
    failure: study.failure,
    newDraft: () =>
      request({
        draft: fresh(strategyOf(draft)),
        experiment: null,
        expanded: true,
      }),
    fromStocks: (draft: Draft) =>
      request({ draft: toDraft(draft), experiment: null, expanded: true }),
    copy: (p: Portfolio) =>
      request({
        draft: toDraft({ ...p, years: blank().years }),
        experiment: null,
        expanded: true,
      }),
    load: (saved: Experiment, expanded: boolean) =>
      request({
        draft: toDraft(saved.report.portfolio),
        experiment: saved,
        expanded,
      }),
    confirm: pending ? () => replace(pending) : undefined,
    cancel: () => setPending(undefined),
  };
}

export function fromExperiment(
  draft: ResearchDraft,
  all: Portfolio[],
): Portfolio {
  const used = new Set(all.map((p) => p.name));
  let name = draft.name;
  for (let i = 1; used.has(name); i++) {
    const suffix = " 副本" + (i === 1 ? "" : " " + i);
    name =
      Array.from(draft.name)
        .slice(0, 40 - suffix.length)
        .join("") + suffix;
  }
  return {
    ...toDraft(draft),
    name,
    id: 0,
    revision: 0,
    years: blank().years,
    started: null,
    ended: null,
    members: draft.members.map(({ code, name }) => ({
      code,
      name,
      joined: "",
    })),
  };
}
