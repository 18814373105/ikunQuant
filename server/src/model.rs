use crate::balance::{Allocation, BalanceDraft, Mode};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Member {
    pub code: String,
    pub name: String,
    pub joined: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(untagged, deny_unknown_fields)]
pub enum Strategy {
    Reversal {
        cap: f64,
        filters: [bool; 2],
        giveback: u32,
    },
    Balance {
        allocations: BTreeMap<String, Allocation>,
        mode: Mode,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        fixed_capital: bool,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Portfolio {
    pub id: i64,
    pub revision: i64,
    pub name: String,
    pub members: Vec<Member>,
    pub capital: f64,
    pub years: u32,
    pub started: Option<String>,
    #[serde(default)]
    pub ended: Option<String>,
    #[serde(flatten)]
    pub strategy: Strategy,
}
impl Portfolio {
    pub fn validate(&self) -> anyhow::Result<()> {
        anyhow::ensure!(self.years > 0, "组合年限无效");
        match ResearchDraft::from(self) {
            ResearchDraft::Reversal(p) => p.validate(),
            ResearchDraft::Balance(p) => p.validate(),
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftMember {
    pub code: String,
    pub name: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExperimentDraft {
    pub name: String,
    pub members: Vec<DraftMember>,
    pub capital: f64,
    pub cap: f64,
    #[serde(default)]
    pub years: u32,
    pub filters: [bool; 2],
    pub giveback: u32,
}
impl From<&Portfolio> for ResearchDraft {
    fn from(p: &Portfolio) -> Self {
        let members = p
            .members
            .iter()
            .map(|m| DraftMember {
                code: m.code.clone(),
                name: m.name.clone(),
            })
            .collect();
        match &p.strategy {
            Strategy::Reversal {
                cap,
                filters,
                giveback,
            } => Self::Reversal(ExperimentDraft {
                name: p.name.clone(),
                members,
                capital: p.capital,
                years: p.years,
                cap: *cap,
                filters: *filters,
                giveback: *giveback,
            }),
            Strategy::Balance {
                allocations,
                mode,
                fixed_capital,
            } => Self::Balance(BalanceDraft {
                name: p.name.clone(),
                members,
                capital: p.capital,
                years: p.years,
                allocations: allocations.clone(),
                mode: *mode,
                fixed_capital: *fixed_capital,
            }),
        }
    }
}
impl ExperimentDraft {
    pub fn validate(&self) -> anyhow::Result<()> {
        use anyhow::ensure;
        ensure!(
            !self.name.trim().is_empty() && self.name.chars().count() <= 40,
            "名称需为 1–40 个字符"
        );
        ensure!(
            self.capital.is_finite() && self.cap.is_finite() && self.capital > 0. && self.cap > 0.,
            "资金须为正数"
        );
        ensure!(
            [0, 1, 3, 5, 10].contains(&self.years) && [0, 2, 3, 5].contains(&self.giveback),
            "参数无效"
        );
        ensure!(!self.members.is_empty(), "请添加成分");
        let mut codes = std::collections::BTreeSet::new();
        for m in &self.members {
            ensure!(
                clean_code(&m.code) && !m.name.trim().is_empty() && codes.insert(&m.code),
                "无效或重复的成分"
            );
        }
        Ok(())
    }
}

// Both draft types reject unknown fields. Their strategy parameters are disjoint,
// so a request mixing a reversal cap with balance allocations cannot be accepted.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ResearchDraft {
    Reversal(ExperimentDraft),
    Balance(crate::balance::BalanceDraft),
}

impl ResearchDraft {
    pub fn name(&self) -> &str {
        match self {
            Self::Reversal(p) => &p.name,
            Self::Balance(p) => &p.name,
        }
    }
    pub fn members(&self) -> &[DraftMember] {
        match self {
            Self::Reversal(p) => &p.members,
            Self::Balance(p) => &p.members,
        }
    }
    pub fn years(&self) -> u32 {
        match self {
            Self::Reversal(p) => p.years,
            Self::Balance(p) => p.years,
        }
    }
    pub fn capital(&self) -> f64 {
        match self {
            Self::Reversal(p) => p.capital,
            Self::Balance(p) => p.capital,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Bar {
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}
pub type History = BTreeMap<String, Vec<Bar>>;
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Trade {
    #[serde(default)]
    pub buy_cost: f64,
    #[serde(default)]
    pub sell_cost: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub adjustments: Vec<Entitlement>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_basis: Option<f64>,
    pub code: String,
    pub anchor: Bar,
    pub signal: Bar,
    pub bought: String,
    pub price: f64,
    pub qty: u64,
    pub available: f64,
    pub exit_anchor: Bar,
    pub exit_day_entry_anchor_high: Option<f64>,
    pub exit_signal: Option<Bar>,
    pub sold: Option<String>,
    pub exit: f64,
    pub reason: String,
    pub high: f64,
    pub highest_close: f64,
    pub mark: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entitlement {
    pub date: String,
    pub units: u64,
    pub income: f64,
}

impl Trade {
    pub fn units(&self) -> u64 {
        self.adjustments.last().map_or(self.qty, |e| e.units)
    }
    pub fn pnl(&self) -> f64 {
        let price = if self.sold.is_some() {
            self.exit
        } else {
            self.mark
        };
        price * self.units() as f64 + self.adjustments.iter().map(|e| e.income).sum::<f64>()
            - self.price * self.qty as f64
            - self.buy_cost
            - self.sell_cost
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Event {
    pub code: String,
    pub day: String,
    pub kind: String,
    pub price: f64,
    pub qty: u64,
    pub why: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Point {
    pub date: String,
    pub value: f64,
    pub cash: f64,
    #[serde(default)]
    pub receivable: f64,
    #[serde(default)]
    pub dividends_paid: f64,
    #[serde(default)]
    pub dividend_tax: f64,
    pub held: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Report<T> {
    pub portfolio: T,
    #[serde(flatten)]
    pub replay: Replay,
}
pub const EXPERIMENT_VERSION: u32 = 7;
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ResearchBasis {
    pub version: u32,
    pub warmup_start: String,
    pub start: String,
    pub benchmark: BTreeMap<String, f64>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Replay {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub actions: crate::execution::Actions,
    pub kind: String,
    pub asof: String,
    pub checked: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub basis: Option<ResearchBasis>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub balance: Option<crate::balance::BalanceResult>,
    pub bars: History,
    pub equity: Vec<Point>,
    pub trades: Vec<Trade>,
    pub events: Vec<Event>,
    pub skipped: Vec<Event>,
    pub notes: Vec<String>,
    pub sources: BTreeMap<String, String>,
}
pub fn now() -> chrono::DateTime<chrono::FixedOffset> {
    chrono::Utc::now().with_timezone(&chrono::FixedOffset::east_opt(28800).unwrap())
}
pub fn clean_code(code: &str) -> bool {
    code.len() == 6 && code.bytes().all(|v| v.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn portfolio_preserves_existing_rounds_and_rejects_mixed_strategies() {
        let mut input = json!({
            "id": 8, "revision": 6, "name": "测试组合", "capital": 100_000., "years": 1,
            "started": "2026-01-05T09:29:59+08:00",
            "members": [
                {"code":"600001","name":"A","joined":"2026-01-02"},
                {"code":"600002","name":"B","joined":"2026-01-05"}
            ],
            "cap":20_000., "filters":[true,false], "giveback":3
        });
        let previous: Portfolio = serde_json::from_value(input.clone()).unwrap();
        previous.validate().unwrap();
        assert!(previous.ended.is_none());
        assert_eq!(
            previous.started.as_deref(),
            Some("2026-01-05T09:29:59+08:00")
        );
        assert!(matches!(previous.strategy, Strategy::Reversal { .. }));
        input["ended"] = json!(null);
        assert_eq!(serde_json::to_value(&previous).unwrap(), input);
        input["mode"] = json!("half");
        input["allocations"] = json!({
            "600001":{"target":40.,"threshold":5.},
            "600002":{"target":50.,"threshold":3.}
        });
        for key in ["cap", "filters", "giveback"] {
            assert!(serde_json::from_value::<Portfolio>(input.clone()).is_err());
            input.as_object_mut().unwrap().remove(key);
        }
        let balance: Portfolio = serde_json::from_value(input.clone()).unwrap();
        balance.validate().unwrap();
        assert!(matches!(
            balance.strategy,
            Strategy::Balance {
                mode: Mode::Half,
                ..
            }
        ));
        assert_eq!(serde_json::to_value(&balance).unwrap(), input);
        let draft = serde_json::to_value(ResearchDraft::from(&balance)).unwrap();
        assert_eq!(draft["allocations"], input["allocations"]);
        assert!(draft["members"][0].get("joined").is_none());
        assert!(draft.get("started").is_none());
        input["unknown"] = json!(1);
        assert!(serde_json::from_value::<Portfolio>(input).is_err());
    }
}
