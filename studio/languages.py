"""Caption modes preserve timing and English words in mixed speech."""
from functools import lru_cache
import unicodedata

WHISPER = dict(auto="Auto / code-switching", en="English", hi="Hindi", te="Telugu",
               ta="Tamil", kn="Kannada", ml="Malayalam", mr="Marathi", bn="Bengali",
               gu="Gujarati", pa="Punjabi", ur="Urdu", as_="Assamese", ne="Nepali",
               sa="Sanskrit", sd="Sindhi")
WHISPER["as"] = WHISPER.pop("as_")
INDIC = dict(brx="Bodo", doi="Dogri", kok="Konkani", ks="Kashmiri", mai="Maithili",
             mni="Manipuri", or_="Odia", sat="Santali", und="Other language")
INDIC["or"] = INDIC.pop("or_")
MODES = {
    "original": "Original / mixed script",
    "roman": "Roman / Latin script",
    "hinglish": "Hinglish / Hindi + English",
    "tenglish": "Tenglish / Telugu + English",
}


@lru_cache(maxsize=1)
def romanizer():
    import uroman
    return uroman.Uroman()


@lru_cache(maxsize=8192)
def caption(value, mode, lang="auto"):
    if mode == "original" or value.isascii():
        return value
    hint = {"hinglish": "hin", "tenglish": "tel"}.get(mode)
    if hint is None:
        hint = {"hi": "hin", "te": "tel", "ta": "tam", "ur": "urd"}.get(lang)
    return romanizer().romanize_string(unicodedata.normalize("NFC", value), lcode=hint) or value
