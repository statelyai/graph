---
"@statelyai/graph": patch
---

The published JSON Schemas write a choice of plain types as `"type": ["string", "null"]` instead of an `anyOf` list. They accept the same documents as before.
