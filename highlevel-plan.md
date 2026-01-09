┌─────────────────────────────────────────────────────────────────┐
│ 1. COLLECT SOURCES                                              │
│    - Open source document (FamilySearch/Ancestry)               │
│    - Extract all persons from household/document                │
│    - Build citations via WikiTree Sourcer API                   │
└─────────────────────────────────────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ 2. MATCH PROFILES (User Review Step)                            │
│    - Attempt auto-match to WikiTree IDs                         │
│    - Show UI for user to confirm/correct matches                │
│    - Mark unmatched as "Create New Profile"                     │
│    - Edit change notes if needed                                │
└─────────────────────────────────────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ 3. BULK APPLY                                                   │
│    - For matched: Open edit pages, paste citations, save        │
│    - For unmatched: Open pre-filled "Add Person" forms          │
└─────────────────────────────────────────────────────────────────┘