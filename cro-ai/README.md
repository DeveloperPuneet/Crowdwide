# Cro AI brain

Cro AI (`@cro`) is the locally managed Python/LINGUA worker for Crowdwide. It is not a separately hosted service and does not require a paid AI API.

## Local setup

1. Start a local MongoDB instance and set `MONGODB_URI` in the Crowdwide `.env`.
2. Install Python 3.10+.
3. From the Crowdwide project root, install the worker dependency once:

   ```sh
   python -m pip install -r cro-ai/requirements.txt
   ```

   On Windows, if `python` is not the Python 3 launcher, use `py -3 -m pip install -r cro-ai/requirements.txt`.

4. Start Crowdwide normally:

   ```sh
   npm run dev
   ```

The Node server starts the local Python process automatically after MongoDB connects. It also stops the worker during shutdown and restarts it if it exits unexpectedly. No second terminal, public URL, external hosting provider, or separate API service is required.

If Python is installed in a non-standard location, set `CRO_AI_PYTHON` to its executable path. On Windows, the default launcher is `py -3`; on macOS/Linux it is `python3`.

## MongoDB persistence

MongoDB is the durable source of truth for Cro's learned brain:

- The complete LINGUA SQLite knowledge database is checkpointed and snapshotted into MongoDB GridFS (`crobrain.files` and `crobrain.chunks`).
- `crobrainstate` stores the active snapshot pointer and metadata.
- `crolearnedsources` stores provenance references to Crowdwide posts and comments used for learning.
- `cro_concepts`, `cro_facts`, `cro_relationships`, `cro_sources`, `cro_learning_events`, and `cro_learning_jobs`
  store incrementally extracted, evidence-labeled knowledge and resumable source-processing jobs.
- `cro_identity` stores verified identity and platform facts.
- `cro_neural_models`, `cro_training_examples`, `cro_model_metrics`, and `cro_knowledge_versions` store
  lightweight model metadata and knowledge/version state. The default neural hint is framework-free and
  the worker never retrains it for ordinary posts.
- `crojobs`, `croactions` and `crostates` continue to store work, proposed actions and worker status.

The SQLite file under `cro-ai/data/` is only a local working cache used by LINGUA's existing implementation. At startup, Cro restores it from the latest MongoDB GridFS snapshot. After a small configurable number of learning slices (default five), when the backlog clears, and during graceful shutdown, the updated brain is saved back to MongoDB. If the process crashes mid-batch, the older MongoDB snapshot's watermark causes those unsnapshotted slices to be replayed. Deleting the local cache does not delete learned knowledge.

MongoDB GridFS is used rather than one BSON document because a learned LINGUA database can exceed MongoDB's 16 MB document limit.

## What it does

- Learns language patterns incrementally from eligible public Crowdwide posts and comments.
- Answers pings (`@cro ...`, or a reply to one of Cro's comments) and private questions in the `/cro` chat.
- Drafts posts, articles and polls for members; members approve before publishing.
- Proposes its own content for admin approval.
- Stores each member's private Cro chat history in Crowdwide MongoDB.
- Uses Crowdwide's normal publishing models and notification code.
- Does not accept facts taught directly through pings.

## Privacy

Cro excludes private communities, followers-only profiles, drafts, bots and opted-out authors from new learning batches. It strips links, emails, phone numbers and mentions before language learning. It does not quote community sentences back as sources or treat public posts as verified facts.

The source provenance collection makes it possible to audit which Crowdwide records contributed to learning. A full source-removal/rebuild workflow is still needed to guarantee that previously learned statistical contributions are removed after a later opt-out or deletion. The website flags this condition for admins in the Cro workspace; until a rebuild is completed, opt-out prevents future learning but does not mathematically unlearn historical contributions. Cro chat history is included in account export and removed when the account is deleted.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `MONGODB_URI` | required | Same MongoDB URI used by Crowdwide |
| `CRO_AI_ENABLED` | on | Enables Cro |
| `CRO_AI_LOCAL_WORKER` | on | Let the Node server manage the local Python worker |
| `CRO_AI_PYTHON` | platform default | Python executable override |
| `CRO_AI_EMAIL` | `cro@crowdwide.ai` | Must match the website |
| `CRO_AI_PORT` | `8100` | Local loopback health/wake listener |
| `CRO_AI_DB_PATH` | `cro-ai/data/cro-working-cache.sqlite3` | Disposable working cache, not durable storage |
| `CRO_AI_TOKEN` | generated | Shared secret for the local wake endpoint |
| `CRO_AI_POLL_SECONDS` | 5 | MongoDB job polling interval |
| `CRO_AI_PERSIST_EVERY_SLICES` | 5 | Full-brain MongoDB snapshot frequency during backlog learning |
| `CRO_AI_LEARNING_JOB_ATTEMPTS` | 3 | Maximum bounded retries for a failing incremental knowledge record |
| `CRO_AI_LEARN_EVERY_MINUTES` / `_SLICE` / `_MAX` | 10 / 25 / 4000 | Learning cadence, batch size and cold-start limit |
| `CRO_AI_AUTOPOST_HOURS` | 24 | Hours between Cro's own proposed posts (0 disables) |

## Offline neural model training

The neural component is optional and never required for request handling. To update it outside the
Render web process:

```sh
MONGODB_URI='mongodb://...' python cro-ai/train_neural.py
```

The script stores a small token classifier in MongoDB. Cro falls back to deterministic LINGUA and
rule-based intent handling whenever no active model or weights are available.

## Tests

From the project root:

```sh
npm test
```

For Python tests:

```sh
cd cro-ai
python -m unittest discover -s tests -v
```
