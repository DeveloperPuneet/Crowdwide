from collections import Counter

from .text import WORD_RE, tokens, words


def _merge_pair(pieces: list[str], pair: tuple[str, str], merged: str) -> list[str]:
    result = []
    i = 0
    while i < len(pieces):
        if i + 1 < len(pieces) and (pieces[i], pieces[i + 1]) == pair:
            result.append(merged)
            i += 2
        else:
            result.append(pieces[i])
            i += 1
    return result


def apply_merges(token: str, merges: list[tuple[str, str, str]]) -> list[str]:
    pieces = list(token)
    for left, right, merged in merges:
        pieces = _merge_pair(pieces, (left, right), merged)
    return pieces


class IncrementalTokenizer:
    """A small corpus-learned pair-merging tokenizer (BPE-like, educational)."""

    def __init__(self, con):
        self.con = con

    def learn(
        self,
        text: str,
        max_merges: int = 100,
        progress_callback=None,
    ) -> int:
        corpus = [list(word) for word in words(text)]
        rules = self.con.execute(
            "SELECT merge_id,left_token,right_token,merged_token "
            "FROM merges ORDER BY merge_id"
        ).fetchall()
        existing_updates = []
        for rule_index, rule in enumerate(rules, start=1):
            pair = (rule["left_token"], rule["right_token"])
            count = self._pair_counts(
                corpus,
                progress_callback=progress_callback,
            ).get(pair, 0)
            if count:
                existing_updates.append((count, rule["merge_id"]))
            corpus = self._merge_corpus(
                corpus,
                pair,
                rule["merged_token"],
                progress_callback,
            )
            if progress_callback:
                progress_callback({
                    "stage": "tokenizer_existing_rules",
                    "stage_completed": rule_index,
                    "stage_total": len(rules),
                })
        if existing_updates:
            self.con.executemany(
                "UPDATE merges SET frequency=frequency+? WHERE merge_id=?",
                existing_updates,
            )

        known_tokens = {rule["merged_token"] for rule in rules}
        made = 0
        new_merges = []
        while made < max_merges:
            pairs = self._pair_counts(
                corpus,
                progress_callback=progress_callback,
            )
            pair = next(
                (
                    candidate
                    for candidate, count in pairs.most_common()
                    if count >= 2 and "".join(candidate) not in known_tokens
                ),
                None,
            )
            if pair is None:
                break

            left, right = pair
            merged = left + right
            count = pairs[pair]
            new_merges.append((left, right, merged, count))
            known_tokens.add(merged)
            corpus = self._merge_corpus(
                corpus,
                pair,
                merged,
                progress_callback,
            )
            made += 1
            if progress_callback:
                progress_callback({
                    "stage": "tokenizer_training_merges",
                    "stage_completed": made,
                    "stage_total": max_merges,
                })
        if new_merges:
            self.con.executemany(
                "INSERT INTO merges(left_token,right_token,merged_token,frequency) "
                "VALUES(?,?,?,?)",
                new_merges,
            )
        return made

    @staticmethod
    def _pair_counts(corpus: list[list[str]], progress_callback=None) -> Counter:
        pairs = Counter()
        for index, sequence in enumerate(corpus, start=1):
            pairs.update(zip(sequence, sequence[1:]))
            if progress_callback and index % 1000 == 0:
                progress_callback({
                    "stage": "tokenizer_pair_counts",
                    "stage_completed": index,
                    "stage_total": len(corpus),
                })
        return pairs

    @staticmethod
    def _merge_corpus(
        corpus: list[list[str]],
        pair: tuple[str, str],
        merged: str,
        progress_callback=None,
    ) -> list[list[str]]:
        result = []
        for index, sequence in enumerate(corpus, start=1):
            result.append(_merge_pair(sequence, pair, merged))
            if progress_callback and index % 1000 == 0:
                progress_callback({
                    "stage": "tokenizer_merging",
                    "stage_completed": index,
                    "stage_total": len(corpus),
                })
        return result

    def tokenize(self, text: str) -> list[str]:
        merges = self.con.execute(
            "SELECT left_token,right_token,merged_token FROM merges ORDER BY merge_id"
        ).fetchall()
        rules = [(row[0], row[1], row[2]) for row in merges]
        result = []
        for token in tokens(text):
            if WORD_RE.fullmatch(token):
                result.extend(apply_merges(token, rules))
            else:
                result.append(token)
        return result
