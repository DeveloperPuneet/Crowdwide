import re

WORD_PATTERN = r"[^\W\d_]+(?:['’-][^\W\d_]+)*"
TOKEN_RE = re.compile(
    rf"{WORD_PATTERN}|\d+(?:[.,]\d+)*|[^\w\s]",
    re.UNICODE,
)
WORD_RE = re.compile(WORD_PATTERN, re.UNICODE)
HEADING_RE = re.compile(r"^#{1,6}\s")

DETERMINERS = {"a", "an", "the", "this", "that", "these", "those", "some", "many"}
AUXILIARIES = {
    "am", "are", "be", "been", "being", "can", "could", "did", "do", "does",
    "had", "has", "have", "is", "may", "might", "must", "shall", "should",
    "was", "were", "will", "would",
}
PRONOUNS = {
    "he", "her", "hers", "him", "his", "i", "it", "its", "me", "my", "our",
    "ours", "she", "their", "theirs", "them", "they", "us", "we", "you", "your",
}
PREPOSITIONS = {
    "about", "above", "across", "after", "around", "at", "before", "between",
    "by", "down", "for", "from", "in", "into", "of", "off", "on", "out", "over",
    "through", "to", "under", "up", "with",
}
CONJUNCTIONS = {"and", "but", "or", "nor", "so", "yet"}
NEGATIONS = {"not", "never", "no", "n't", "cannot"}
ADJECTIVES = {
    "bright", "different", "domestic", "financial", "flat", "great", "heavy",
    "human", "intelligent", "interesting", "lower", "natural", "new", "quiet",
    "small", "thoughtful", "wild",
}
VERBS = {
    "allows", "attracts", "breathe", "breathes", "communicate", "communicates",
    "contain", "contains", "controls", "conduct", "describe", "digest", "explain",
    "explained", "falls", "flow", "flows", "fly", "grow", "growing", "help",
    "helps", "lay", "learn", "learning", "leave", "live", "lives", "made", "move",
    "moves", "need", "occupies", "playing", "processes", "produce", "pumps", "read",
    "reads", "runs", "explains", "understand", "understands", "arrived",
    "walks", "walked", "sleeps", "eats", "gave", "answered", "reads",
    "revolves", "sit", "sits", "shine", "shines", "shows", "study",
    "studies", "swim", "travels", "use", "used", "welcome", "write", "writes",
}


def tokens(text: str) -> list[str]:
    return [match.group().casefold() for match in TOKEN_RE.finditer(text)]


def words(text: str) -> list[str]:
    content = "\n".join(
        line for line in text.splitlines() if not HEADING_RE.match(line.strip())
    )
    return [token for token in tokens(content) if WORD_RE.fullmatch(token)]


def sentences(text: str) -> list[str]:
    result = []
    for line in text.splitlines():
        line = line.strip()
        if not line or HEADING_RE.match(line):
            continue
        result.extend(
            part.strip()
            for part in re.split(r"(?<=[.!?])\s+", line)
            if part.strip()
        )
    return result


def shape(sentence: str) -> str:
    """Produce a shallow surface pattern, not a grammatical analysis."""
    out = []
    for token in tokens(sentence):
        if WORD_RE.fullmatch(token):
            if token in DETERMINERS:
                out.append("DET")
            elif token in AUXILIARIES:
                out.append("AUX")
            elif token in PRONOUNS:
                out.append("PRON")
            elif token in PREPOSITIONS:
                out.append("PREP")
            elif token in CONJUNCTIONS:
                out.append("CONJ")
            elif token in ADJECTIVES or token.endswith(
                ("able", "ful", "ible", "ive", "less", "ous")
            ):
                out.append("ADJ")
            elif token.endswith("ly"):
                out.append("ADV")
            elif token in VERBS or token.endswith(("ed", "ing")):
                out.append("VERB")
            else:
                out.append("WORD")
        elif token[0].isdigit():
            out.append("NUM")
        else:
            out.append(token)
    return " ".join(out)
