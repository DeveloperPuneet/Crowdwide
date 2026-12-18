# Cro AI architecture

## Existing architecture (before the independent redesign)

Crowdwide's Node application owns the Cro account, routes, access checks,
rate limits, privacy and learning opt-outs, action validation, publication,
notifications, and member/admin approval. The Python process in `cro-ai/`
is started and supervised locally by `src/services/croAi.js`; it reads
eligible Crowdwide content and queued Cro jobs from the same MongoDB.
Generated output is written as a proposed `croactions` record. Node remains
the only component that publishes it.

The Python worker currently imports the separate `lingua` package in its
brain, intent parser, and writer. It initializes a LINGUA logic/grammar
brain and a SQLite n-gram learner, snapshots that database to the
`crobrain` GridFS bucket, and restores it at startup. It also keeps a
separate MongoDB knowledge graph: simple definition/property patterns become
facts with source IDs and low confidence, while posts and comments are
processed in bounded slices. The facts are searchable, but contradictory
claims are not explicitly marked. A framework-free token-score classifier
and offline training script exist, but the classifier is not a neural
language model and does not provide the response engine.

Relevant integration points are:

- `src/services/croAi.js`: account, privacy and publication policies,
  worker lifecycle, local wake-up, and admin learning view.
- `src/controllers/croController.js` and `src/routes/web.js`: existing
  `/cro` chat, draft, action, and approval routes.
- `cro-ai/cro_ai/service.py`, `store.py`, `brain.py`, `knowledge.py`,
  `intent.py`, and `writer.py`: local work queue, learning, responses, and
  MongoDB access.
- `src/models/CroJob.js`, `CroAction.js`, `CroState.js`, and
  `CroConversation.js`: persistent interface contracts with the website.

## Baseline measurement and implementation options

Measurements were taken in the current x86_64 container (2 logical CPUs,
about 450 MiB reported available RAM, Python 3.14.2). A fresh LINGUA brain
with its starter data took 1.049 s to initialize; one `What is a cat?`
question took 9.2 ms; process peak RSS was 45,660 KiB. These are local
single-run baselines, not production capacity guarantees.

| Option | Availability / resource profile | Decision |
|---|---|---|
| Current LINGUA + SQLite brain | Available in-tree; measured above, but couples Cro's runtime to LINGUA and snapshots a full database. | Retain the LINGUA project, remove it from Cro's runtime. |
| NumPy model | Not installed; adds a compiled dependency and can improve matrix throughput, but is unnecessary for a small CPU model. | Do not add a dependency for this model size. |
| PyTorch / Transformers model | Neither is installed; introduces large packages and typical model weights/RAM well beyond this service's compact local target. | Do not use or imply large-LLM capabilities. |
| Pure-Python compact neural network | Requires no numerical framework and has predictable bounded vocabulary, embedding, and batch sizes. | Use a small trainable CBOW next-token network; use its embeddings for semantic retrieval and its probabilities for basic continuation only. |

The small network is a language-pattern component, not a general-purpose
LLM. It will not be used to assert facts. Factual answers must be composed
from retrieved, attributed, confidence-labeled claims; unsupported questions
must remain unanswered. Intent parsing and text operations will use Cro-owned
rules and evidence retrieval rather than LINGUA.

## Current generation assessment

The CBOW network is deliberately **not treated as a coherent conversation or
article generator**. It has static 16-dimensional token embeddings, a
four-token left context and negative-sampling training. It has no contextual
token representations, attention, sentence-level objective, pretrained
language knowledge, or useful guarantee of grammatical continuations. Its
vocabulary is capped at 768 tokens (at most 25,344 scalar parameters), so
calling its next-token samples natural language would be misleading.

Cro now separates that model from user-facing text generation:

- The neural CBOW model remains incrementally trainable and can contribute
  token-vector similarity; generated continuations are not used in answers
  or content.
- Question understanding and multi-turn reference resolution use explicit
  Cro-owned parsing over at most the last three completed Q&A pairs.
- `cro_ai/generation.py` implements controlled natural-language generation
  for articles. It plans a title, introduction, attributed evidence, evidence
  limitations and conclusion, then realizes retrieved claims as a readable
  outline. It fails closed without at least two distinct sourced statements.
- Replies compose retrieved evidence and label it as unverified. Polls are
  generated from distinct supplied or learned options.

This grounded generator is a practical lightweight text-generation
architecture, **not a pretrained neural language model**. It improves
coherence and factual restraint, not open-domain fluency. A compact pretrained
decoder was not integrated: this environment could not resolve external
model hosts, a model download/runtime would add unmeasured deployment
dependencies, and no validated quantized artifact is present in the
repository. Do not describe the current Cro system as LLM-equivalent.

## Worker resource measurement

A synthetic benchmark ran in the local development container with the Python
worker, `mongomock`, 120 eligible posts, 120 eligible comments, one
four-example neural batch, and 100 repeated fact-grounded questions:

| Metric | Measurement |
|---|---:|
| Ingested public sources | 240 |
| Extracted facts | 360 |
| Model vocabulary / parameter count | 18 / 594 |
| Source ingestion wall time / CPU time | 2.967 s / 2.918 s |
| One bounded training batch wall time / CPU time | 0.020 s / 0.020 s |
| Fact-answer latency, median / p95 | 10.827 ms / 11.179 ms |
| Python process peak RSS | 38,084 KiB |

These are repeatable local measurements of the worker logic with an in-memory
MongoDB test double, not a Render benchmark. RSS excludes the Node service and
external MongoDB; database network latency, cold starts, and concurrent
platform traffic are not represented. The ingestion loop can consume nearly
one CPU core while processing a slice, so user jobs are drained before
background learning, and the per-slice size remains bounded. A Render free
instance deployment and its actual CPU/RAM limits could not be exercised
from this environment; the measurements do not certify a production
resource fit.

## Independent target architecture

1. **Website boundary:** Keep the existing Node routes, access checks,
   opt-outs, approved publication path, and job contracts. Do not let the
   worker publish posts or comments directly.
2. **Per-source knowledge:** Process each currently eligible public post as
   its own source record. Extract concepts and simple factual claims, keep
   source and author attribution, detect duplicate content, and flag
   competing claims instead of treating user-generated statements as
   verified facts. Search knowledge as soon as extraction is accepted.
3. **Independent neural model:** Use a bounded, pure-Python neural
   bag-of-context (CBOW) next-token model with learned token embeddings.
   Keep it small enough for CPU inference and low memory. The model provides
   semantic token vectors and basic, explicitly non-factual generation; it
   does not replace evidence-backed answer composition.
4. **Separate incremental training:** Queue only eligible, cleaned training
   examples after source extraction. Train a bounded number of examples in
   a background slice, validate a candidate against held-out windows, and
   publish immutable model versions through a MongoDB active-version
   pointer. Expiring processing leases make queued work recoverable after a
   restart. Keep the active model in memory for inference.
5. **MongoDB persistence:** Store knowledge, source provenance, jobs,
   metrics, model versions, weights, and the active pointer in dedicated
   Cro collections. No SQLite brain snapshot or external inference service
   is required.

## MongoDB data boundary for the requested fresh start

Collections used only for Cro learning/model state and proposed for a
future, separately backed-up reset are:

- `crobrain.files` and `crobrain.chunks` (legacy LINGUA snapshots)
- `crobrainstate` (legacy snapshot pointer)
- `crolearnedsources`
- `cro_learning_checkpoints`
- `cro_learning_jobs`
- `cro_learning_events`
- `cro_sources`
- `cro_concepts`
- `cro_facts`
- `cro_relationships`
- `cro_training_examples`
- `cro_neural_models`
- `cro_model_metrics`
- `cro_knowledge_versions`

`cro_identity` is intentionally preserved because it holds essential Cro
identity/configuration facts. `crojobs`, `croactions`, `crostates`, and
`croconversations` are operational/interface data and are not learning
corpora; they are also preserved. All Crowdwide content, accounts, settings,
and other collections are out of scope. The list must be checked against
the target database and backed up before any data is cleared. No database
data is deleted as part of this source change.
