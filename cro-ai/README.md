# Cro AI

Cro AI (`@cro`) is Crowdwide's independent, locally managed Python worker.
It does not import or call LINGUA, use an external AI API, or require a
cloud inference service. The separate `lingua/` project remains in this
repository and is not part of Cro's runtime.

## Local setup

1. Start MongoDB and configure `MONGODB_URI` in Crowdwide's `.env`.
2. Install Python 3.10+ and the small worker dependencies:

   ```sh
   python -m pip install -r cro-ai/requirements.txt
   ```

3. Start Crowdwide normally with `npm run dev`. The Node app starts,
   supervises, and stops the local worker.

No separate Cro host, public URL, or second terminal is needed. If Python
is installed at a non-standard location, set `CRO_AI_PYTHON`. On Windows
the default launcher is `py -3`; on macOS/Linux it is `python3`.

## Architecture

Node retains the Cro account, routes, privacy gates, rate limits, output
validation, notifications, and approval workflows. The worker reads
eligible public posts/comments and queued jobs from MongoDB, and stores its
responses as proposed Cro actions. Node publishes through Crowdwide's
existing post/comment path; the worker never publishes directly.

Cro has two separate learning paths:

- **Evidence store:** Each eligible source is cleaned and processed
  individually. Simple claims, concepts, and relationships are stored with
  source IDs, author IDs, a content hash, and an explicitly unverified
  confidence. Exact duplicate sources are linked to their canonical
  source; competing claims are marked as conflicting. Extracted claims are
  searchable as soon as they are written.
- **Neural model:** Cro has a small pure-Python CBOW next-token network with
  16-dimensional token embeddings and a bounded vocabulary of 768 tokens.
  It learns from eligible, cleaned public posts in batches of at most
  `CRO_AI_TRAIN_BATCH_SIZE` examples. A held-out-window validation check
  gates model publication. The active version is loaded once from MongoDB
  at worker startup and remains in memory for inference. This network is
  not a coherent free-form generator: its embeddings assist lightweight
  lexical similarity, and sampled continuations are not used in replies or
  articles.

**Generation:** Cro uses a separate controlled language-generation pipeline
(`cro_ai/generation.py`) for articles. It plans an introduction, attributed
evidence section, limitations, and conclusion, then realizes only retrieved
claims plus explicit connective text. Questions are parsed by Cro-owned
logic, resolved against the last three completed Q&A pairs, and answered
from MongoDB evidence. This produces coherent, bounded writing without
claiming LLM fluency or making up facts. Polls use distinct supplied or
learned options and remain in the existing approval workflow.

The worker's bounded training queue uses processing leases and retry limits.
An expired lease can be claimed after a restart. Model documents are
immutable; MongoDB's `cro_model_state` record points to the active model
version. A batch identifier prevents retraining if the worker restarts after
publishing model weights but before marking its queue records complete.

## MongoDB collections

Cro's knowledge and training state lives in `cro_concepts`, `cro_facts`,
`cro_relationships`, `cro_sources`, `cro_learning_events`,
`cro_learning_jobs`, `cro_learning_checkpoints`, `crolearnedsources`,
`cro_training_examples`, `cro_neural_models`, `cro_model_metrics`,
`cro_model_state`, and `cro_knowledge_versions`. `cro_identity` contains
verified Cro/Crowdwide identity data and is not part of learned knowledge.
`crojobs`, `croactions`, `crostates`, and `croconversations` are the
operational website/worker interface and are not learning corpora.

The previous SQLite/GridFS brain is no longer loaded or written. Existing
legacy GridFS data may remain until a separately reviewed, backed-up
cleanup is approved; the worker does not need it.

## Privacy and provenance

The worker checks published status, public-community visibility, author
profile visibility, bot status, and Cro learning opt-outs when enumerating
sources and rechecks eligibility before extraction and training. It removes
links, email addresses, phone numbers, mentions, code, and blocked text
before learning. Comments inherit the visibility of their parent post.
Private chat history is only used for that member's response context and is
not added to the learning queue.

Opting out prevents future use and flags the model for a clean rebuild
because a learned neural model cannot subtract a single author's past
updates. The admin Cro page shows persisted learning stages, eligible
source text, source IDs, permitted author names, outcomes, extracted
concept/fact counts, and MongoDB-backed queue statistics. The status panel
refreshes every five seconds while visible and requires admin-panel access.

The worker records a learning-stage timestamp and source metadata in
`cro_learning_jobs`. Stale processing jobs are retried after three minutes;
training examples retain their existing expiring leases. Private conversations
are not included in either learning queue.

## Configuration

| Variable | Default | Meaning |
|---|---:|---|
| `MONGODB_URI` | required | Same database connection used by Crowdwide |
| `CRO_AI_ENABLED` | on | Enables Cro |
| `CRO_AI_LOCAL_WORKER` | on | Let Node manage the local Python worker |
| `CRO_AI_PYTHON` | platform default | Python executable override |
| `CRO_AI_EMAIL` | `cro@crowdwide.ai` | Cro account email |
| `CRO_AI_PORT` | `8100` | Loopback health/wake listener |
| `CRO_AI_TOKEN` | generated | Shared secret for the local wake endpoint |
| `CRO_AI_POLL_SECONDS` | `5` | MongoDB job polling interval |
| `CRO_AI_LEARNING_JOB_ATTEMPTS` | `3` | Maximum retries for source extraction |
| `CRO_AI_LEARN_EVERY_MINUTES` / `_SLICE` / `_MAX` | `10` / `25` / `4000` | Learning cadence, batch size, and cold-start limit |
| `CRO_AI_TRAIN_BATCH_SIZE` | `4` | Maximum posts in one neural training batch (bounded to 1–16) |
| `CRO_AI_AUTOPOST_HOURS` | `24` | Hours between Cro's own proposed posts (0 disables) |

## Tests

From the project root:

```sh
python -m unittest discover -s cro-ai/tests -v
npm test
```
