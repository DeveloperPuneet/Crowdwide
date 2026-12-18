"""Small English morphology helpers shared by the parser and the realizer."""
from __future__ import annotations

import re

from ..english_grammar import IRREGULAR_NOUNS, IRREGULAR_VERBS, verb_forms

_REV_NOUNS = {plural: single for single, plural in IRREGULAR_NOUNS.items()}
_FVES = {
    "wolves": "wolf", "knives": "knife", "lives": "life", "wives": "wife", "leaves": "leaf",
    "shelves": "shelf", "halves": "half", "calves": "calf", "loaves": "loaf",
    "thieves": "thief", "scarves": "scarf", "elves": "elf", "selves": "self",
}
_FVES_INV = {v: k for k, v in _FVES.items()}
_KEEP = {
    "bus", "gas", "lens", "series", "species", "news", "iris", "chess", "physics",
    "mathematics", "analysis", "basis", "crisis", "status", "virus", "bonus", "cactus",
    "focus", "glass", "grass", "class", "mass", "boss", "moss", "cross", "dress", "this",
    "his", "is", "was", "has", "does", "yes", "always", "its", "us", "plus", "minus",
    "sheep", "deer", "fish", "moose", "aircraft", "bias", "atlas", "canvas", "pancreas",
    "hippopotamus", "octopus", "platypus", "walrus", "asparagus", "citrus", "campus",
}
_O_ES = {"hero", "potato", "tomato", "echo", "veto", "torpedo"}
VOWELS = "aeiou"


def singular(word: str) -> str:
    w = word.lower()
    if w in _REV_NOUNS:
        return _REV_NOUNS[w]
    if w in _KEEP or len(w) <= 2 or not w.isalpha():
        return w
    if w in _FVES:
        return _FVES[w]
    if w.endswith("ses") and w[:-2] in _KEEP:
        return w[:-2]
    if w.endswith("ies") and len(w) > 4:
        return w[:-3] + "y"
    if w.endswith(("sses", "shes", "ches", "xes", "zes")):
        return w[:-2]
    if w.endswith("oes") and w[:-2] in _O_ES:
        return w[:-2]
    if w.endswith(("ss", "us", "is")):
        return w
    if w.endswith("s"):
        return w[:-1]
    return w


def pluralize(word: str) -> str:
    w = word.lower()
    if w in IRREGULAR_NOUNS:
        return IRREGULAR_NOUNS[w]
    if w in _FVES_INV:
        return _FVES_INV[w]
    if w in _KEEP and not w.endswith("s"):
        return w
    if re.search(r"(?:s|x|z|ch|sh)$", w):
        return w + "es"
    if re.search(r"[^aeiou]y$", w):
        return w[:-1] + "ies"
    if w in _O_ES:
        return w + "es"
    return w + "s"


def pluralize_phrase(phrase: str) -> str:
    words = phrase.split(" ")
    if words[0][:1].isdigit():
        return phrase
    words[-1] = pluralize(words[-1])
    return " ".join(words)


def singular_phrase(phrase: str) -> str:
    words = phrase.split(" ")
    if words[0][:1].isdigit():
        return phrase
    words[-1] = singular(words[-1])
    return " ".join(words)


_REV_VERBS: dict[str, str] = {}
for _base, (_third, _past, _part, _ing) in IRREGULAR_VERBS.items():
    for _form in (_third, _ing):
        _REV_VERBS[_form] = _base


def lemma(word: str) -> str:
    w = word.lower()
    if w in _REV_VERBS:
        return _REV_VERBS[w]
    if w.endswith("ies") and len(w) > 4:
        return w[:-3] + "y"
    if w.endswith(("sses", "shes", "ches", "xes", "zes")):
        return w[:-2]
    if w.endswith("oes"):
        return w[:-2]
    if w.endswith("s") and not w.endswith(("ss", "us", "is")):
        return w[:-1]
    return w


def third_person(base: str) -> str:
    return verb_forms(base)["third_singular"]


def article(word: str) -> str:
    w = word.lower()
    if w.startswith(("hour", "honest", "heir")):
        return "an"
    if w.startswith(("uni", "use", "usu", "eu", "one")):
        return "a"
    return "an" if w[:1] in VOWELS else "a"


BASE_VERBS = set("""
accept add admire allow answer appear arrive ask attack attract bake bark bathe be beat become begin bend bite
bleed blow boil bounce break breathe bring build burn buy call carry catch chase chew choose clean climb close
collect come contain cook copy cost count cover crawl create cross cry cut dance dig digest dissolve do draw
dream drink drive drop eat enjoy enter explode fall farm feed feel fight find fish float flow fly fold follow
forget freeze gather give glow go grow guard hate have hear heat help hide hit hold hop hunt hurt jump keep kick
kill know land laugh lay lead leap learn leave lie lift like listen live look love make mean measure meet melt
move need open organize orbit own paint pass pay peel play pour produce protect pull pump push read reach
remember rest ride ring rise roar rot rub run sail save say scratch see seek sell send shine shrink sing sink
sit sleep slide smell snow sound speak spin stand start stay steal stick sting stop study sweat swim swing take
talk taste teach tell think throw touch travel trust try turn understand use visit wait walk wash watch wear
weigh win wish work write yell eat graze hunt migrate hibernate evaporate condense reflect absorb emit generate
conduct reproduce transport carry connect support pollinate bloom sprout swallow squeeze stretch tie wag whistle
""".split())

ADVERBS = {"soon", "late", "early", "now", "today", "yesterday", "tomorrow", "here", "there", "again", "away", "back", "fast", "slowly", "quickly", "well", "high", "low", "far", "quietly", "loudly", "easily",
           "hard", "deep", "silently", "alone", "together", "daily", "everywhere", "underwater", "outside", "inside"}
PREPS = {"in", "on", "at", "under", "near", "above", "below", "beside", "behind", "from", "with",
         "over", "between", "into", "onto", "through", "around", "across", "to", "for", "by", "of", "about"}
