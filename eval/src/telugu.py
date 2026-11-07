import re
import unicodedata
from typing import Set, Tuple, List, Optional

TELUGU_DIGIT_MAP = str.maketrans("౦౧౨౩౪౫౬౭౮౯", "0123456789")

ROMANIZED_TELUGU_TOKENS = [
    "naaku", "naku", "kavali", "kavalsina", "cheyyandi", "cheyandi",
    "undi", "ledu", "pappu", "biyyam", "nune", "paalu", "perugu",
    "nayyi", "bellam", "uppu", "panchadara"
]
ROMANIZED_LEAK_REGEX = re.compile(
    r"\b(" + "|".join(ROMANIZED_TELUGU_TOKENS) + r")\b",
    re.IGNORECASE
)

# Common Telugu case endings and inflectional suffixes
TELUGU_SUFFIXES = ["ే", "ని", "ను", "లో", "తో", "కి", "కు", "లు", "ల"]

def convert_telugu_digits(text: str) -> str:
    """Converts Telugu numerals (౦-౯) to standard ASCII digits (0-9)."""
    if not text:
        return ""
    return str(text).translate(TELUGU_DIGIT_MAP)

def normalize_text(text: str) -> str:
    """
    Normalizes text according to Section 4.1:
    1. Unicode NFC normalization.
    2. Remove zero-width joiner (U+200D).
    3. Remove zero-width non-joiner (U+200C).
    4. Lowercase Latin characters.
    5. Collapse repeated whitespace.
    6. Strip leading and trailing whitespace.
    """
    if not text:
        return ""
    # 1. NFC
    s = unicodedata.normalize("NFC", str(text))
    # 2 & 3. Remove ZWJ and ZWNJ
    s = s.replace("\u200d", "").replace("\u200c", "")
    # 4. Lowercase Latin
    s = s.lower()
    # 5 & 6. Collapse and strip whitespace
    s = re.sub(r"\s+", " ", s).strip()
    return s

def is_telugu_letter(char: str) -> bool:
    """Checks if a character is a Telugu letter or vowel sign (ignoring digits/punctuation)."""
    o = ord(char)
    if 0x0C00 <= o <= 0x0C7F:
        cat = unicodedata.category(char)
        # Lo (other letter), Mn (nonspacing mark), Mc (spacing combining mark)
        return cat in ("Lo", "Mn", "Mc")
    return False

def is_latin_letter(char: str) -> bool:
    """Checks if a character is a Latin alphabet letter."""
    return char.isascii() and char.isalpha()

def classify_language(text: str) -> str:
    """
    Classifies text as 'te', 'en', or 'mixed' according to Section 6:
    - Count Telugu-script letters and Latin-script letters (ignoring digits, punctuation, whitespace).
    - telugu_ratio = telugu_letters / (telugu_letters + latin_letters)
    - 'te' if ratio >= 0.35
    - 'en' if ratio <= 0.05
    - 'mixed' otherwise.
    - If only Roman letters -> 'en'.
    - If no eligible letters -> 'en' (default).
    """
    if not text:
        return "en"

    normalized = normalize_text(text)
    telugu_count = 0
    latin_count = 0

    for ch in normalized:
        if is_telugu_letter(ch):
            telugu_count += 1
        elif is_latin_letter(ch):
            latin_count += 1

    total_letters = telugu_count + latin_count
    if total_letters == 0:
        return "en"

    if telugu_count == 0:
        return "en"

    ratio = telugu_count / total_letters
    if ratio >= 0.35:
        return "te"
    elif ratio <= 0.05:
        return "en"
    else:
        return "mixed"

def classify_reply_language(text: str) -> str:
    """
    Reply language classification per Section 7.1:
    - 'te' if Telugu-letter ratio >= 0.30
    - 'en' if ratio <= 0.05
    - Values between these thresholds are 'mixed'.
    """
    if not text:
        return "en"

    normalized = normalize_text(text)
    telugu_count = 0
    latin_count = 0

    for ch in normalized:
        if is_telugu_letter(ch):
            telugu_count += 1
        elif is_latin_letter(ch):
            latin_count += 1

    total_letters = telugu_count + latin_count
    if total_letters == 0:
        return "en"

    if telugu_count == 0:
        return "en"

    ratio = telugu_count / total_letters
    if ratio >= 0.30:
        return "te"
    elif ratio <= 0.05:
        return "en"
    else:
        return "mixed"

def get_char_ngrams(s: str, n: int) -> Set[str]:
    """Extracts character n-grams from a normalized string."""
    clean = re.sub(r"\s+", "", s)
    if len(clean) < n:
        return {clean} if clean else set()
    return {clean[i:i+n] for i in range(len(clean) - n + 1)}

def compute_ngram_similarity(s1: str, s2: str) -> float:
    """
    Computes combined 2-gram and 3-gram Sorensen-Dice similarity between two strings.
    """
    if not s1 or not s2:
        return 0.0
    if s1 == s2:
        return 1.0

    # 2-grams
    g2_1 = get_char_ngrams(s1, 2)
    g2_2 = get_char_ngrams(s2, 2)
    sim2 = (2.0 * len(g2_1 & g2_2)) / (len(g2_1) + len(g2_2)) if (len(g2_1) + len(g2_2)) else 0.0

    # 3-grams
    g3_1 = get_char_ngrams(s1, 3)
    g3_2 = get_char_ngrams(s2, 3)
    sim3 = (2.0 * len(g3_1 & g3_2)) / (len(g3_1) + len(g3_2)) if (len(g3_1) + len(g3_2)) else 0.0

    return 0.5 * sim2 + 0.5 * sim3

def strip_telugu_inflection(word: str) -> List[str]:
    """
    Generates possible base forms of an inflected Telugu word by removing common case endings.
    Does not damage short words (< 3 chars).
    """
    forms = [word]
    if len(word) < 3:
        return forms

    # Special handling for accusative ending 'న్ని' -> 'ం' (e.g. బియ్యాన్ని -> బియ్యం)
    if word.endswith("న్ని"):
        forms.append(word[:-3] + "ం")

    for suf in TELUGU_SUFFIXES:
        if word.endswith(suf) and len(word) - len(suf) >= 2:
            base = word[:-len(suf)]
            forms.append(base)
            # If removing 'ే' exposes a base ending in 'ు' (e.g. కందిపప్పే -> కందిపప్పు)
            # In Telugu unicode: కందిపప్పు ends with ు (0x0C41).
            # When emphatic 'ే' (0x0C47) is attached: ు is replaced by ే -> కందిపప్పే.
            # So recovering the base replaces ే with ు!
            if suf == "ే":
                forms.append(base + "ు")

    return list(dict.fromkeys(forms))

def detect_romanized_telugu_leak(reply_text: str) -> List[str]:
    """Finds Romanized Telugu tokens that leaked into the reply."""
    if not reply_text:
        return []
    matches = ROMANIZED_LEAK_REGEX.findall(reply_text)
    return [m.lower() for m in matches]

