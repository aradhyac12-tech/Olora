# Connection strength and introduction chance

Goal: when you look for someone, you should see **which route is most likely to work and why**, and how close each of your own connections really is.
Everything is an **estimate from what Olora records**. It is not a promise, and it uses no hidden data.

## What the research says (and how it shaped the model)

| Finding | Source | Used how |
|---|---|---|
| Tie strength has several parts: time, intimacy, intensity, reciprocal services | Granovetter 1973 | The edge score combines duration, type, people in common, corroboration, shared context and shared history |
| Simple proxies (mutual friends, recency, reciprocity, frequency) do much of the work; a model reached about 85% on strong vs weak | Gilbert and Karahalios, CHI 2009 | Mutual connections and duration carry most of the weight; no machine learning |
| The strength of weak ties is an inverted U: moderately weak ties gave the most job mobility | Rajkumar et al., Science 2022 | Strength means "how close", never "how good". A "New connection" is shown plainly, not as a warning |
| An introduction lands when the introducer has a strong, recent, two-way tie and shared context; a weak tie can only forward | Affinity (practitioner data) | The route chance weights your tie to the introducer and the introducer's tie to the person |
| Introducers hold back when outcomes are poor or they feel competitive pressure | Zhelyazkov | The introducer's own record (how often they pass requests on, how fast) is part of the chance |

## Layer 1: how close two people are (`edgeStrength`)

Score 0..1 from real stored facts only (weights in `W_EDGE`): duration since both confirmed (20%), declared type (15%, a prior only because it is self-declared),
people in common (20%), corroboration: met in person with Tap, backed by a verified identity link (15%), communities and universities both show (10%),
introductions between the two that went through (20%). Each count saturates, so the tenth mutual connection counts far less than the first.
Bands: New connection (<0.20), Building, Established, Close (>=0.70).
Nothing about messaging or activity is used because Olora does not record any. Nothing is invented.

## Layer 2: chance an introduction goes through (`routeChance`)

`chance = P(introducer agrees) x P(target agrees)`, each floored at 0.25 so one weak input never reads as "impossible":
- introducer: 60% your tie with them, 40% their reliability (share of requests they passed on, smoothed so one answer never decides it; median answer time; verified email or identity);
- target: 50% the introducer's tie with the target, 30% how often the target accepts introductions (smoothed), 20% people you and the target have in common.
Bands: Good chance (>=0.50), Fair chance (>=0.30), Lower chance. A path longer than two steps cannot be requested, so it gets **no chance** at all.
A brand-new network honestly reads "Lower chance": that is the model being truthful, not broken.

## Privacy (tested)

- You see reasons only for **your own** connections.
- For a route you see: your own tie (band and reasons) and **one overall band**. Nothing about how the introducer behaves with other people is returned (removed in the Connection Path redesign).
- The introducer-to-target tie, the target's acceptance record and the common-people count feed the band but are **never returned**: no scores, no factors. The PG test fails if the response contains `score`, `mutuals`, `connectorTarget`, `openness` or `accepted`.
- Deeper people on a longer path are still never named.
- Routes come back best first (requestable before informational, then by chance).

## Calibration (honest limits)

The weights are starting values from the literature, **not yet fitted to Olora outcomes**. Every created request stores its estimate in `route_estimates`
(band and score, migration 0056, never shown). When there are enough finished requests, compare estimate vs accepted/declined/expired and adjust `W_EDGE` and the route weights.
Until then the bands should be read as ordering ("this route is likelier than that one"), not as probabilities.

## Files

`apps/api/src/strength/model.ts` (pure scoring) · `service.ts` (reads the signals) · `routes.ts` (adds `strength` to `GET /v1/connections`, `insight` to routes in `POST /v1/search/by-username`, stores the estimate on `POST /v1/introductions`) ·
UI: `web/network.js` (`routeWhy`, pills, thread weight), `web/app.js` (route list, connection card) · tests: `strength.model.unit.test.ts` (8), `pg/strength.integration.test.ts` (3), `orb.e2e.mjs`.
