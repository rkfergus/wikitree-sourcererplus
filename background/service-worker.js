// Main orchestration logic
class BulkSourcerController {
  constructor() {
    this.currentSession = null;
    this.setupMessageHandlers();
  }

  setupMessageHandlers() {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      this.handleMessage(message, sender).then(sendResponse);
      return true; // Keep channel open for async response
    });
  }

  async handleMessage(message, sender) {
    switch (message.action) {
      case 'extractHousehold':
        return this.extractHousehold(sender.tab.id);
      
      case 'startBulkSession':
        return this.startBulkSession(message.data);
      
      case 'applyAllCitations':
        return this.applyAllCitations();
      
      case 'searchWikiTreeProfile':
        return this.searchWikiTreeProfile(message.person);
      
      case 'getSessionState':
        return { session: this.currentSession };
      
      default:
        console.warn('Unknown action:', message.action);
    }
  }

  async extractHousehold(tabId) {
    // Inject and run extraction based on current site
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => window.bulkSourcerExtract?.() || null
    });
    return result?.result;
  }

  async startBulkSession(data) {
    const { sourceUrl, sourceType, householdMembers, citation } = data;
    
    this.currentSession = {
      id: Date.now(),
      sourceUrl,
      sourceType,
      citation,
      members: householdMembers.map(member => ({
        ...member,
        wikitreeId: null,
        matchStatus: 'pending', // pending, matched, manual, create_new
        matchConfidence: 0,
        citationApplied: false
      })),
      changeNote: this.generateChangeNote(sourceType, data),
      status: 'matching' // matching, ready, applying, complete
    };

    // Auto-match profiles
    await this.autoMatchProfiles();
    
    return { session: this.currentSession };
  }

  async autoMatchProfiles() {
    for (const member of this.currentSession.members) {
      try {
        const matches = await this.searchWikiTreeProfile(member);
        
        if (matches.length === 1 && matches[0].confidence > 0.8) {
          member.wikitreeId = matches[0].id;
          member.matchStatus = 'matched';
          member.matchConfidence = matches[0].confidence;
        } else if (matches.length > 0) {
          member.possibleMatches = matches;
          member.matchStatus = 'manual';
        } else {
          member.matchStatus = 'create_new';
        }
      } catch (err) {
        console.error('Match error for', member.name, err);
        member.matchStatus = 'manual';
      }
    }
    
    this.currentSession.status = 'ready';
  }

  async searchWikiTreeProfile(person) {
    // Use WikiTree API to search for matching profiles
    const searchParams = new URLSearchParams({
      action: 'searchPerson',
      fields: 'Id,Name,BirthDate,DeathDate,BirthLocation',
      FirstName: person.firstName || '',
      LastName: person.lastName || '',
      BirthDate: person.birthYear || '',
      limit: 10
    });

    try {
      const response = await fetch(
        `https://api.wikitree.com/api.php?${searchParams}`
      );
      const data = await response.json();
      
      return (data[0]?.matches || []).map(match => ({
        id: match.Name,
        displayName: `${match.FirstName} ${match.LastName}`,
        birthDate: match.BirthDate,
        deathDate: match.DeathDate,
        birthLocation: match.BirthLocation,
        confidence: this.calculateMatchConfidence(person, match)
      }));
    } catch (err) {
      console.error('WikiTree API error:', err);
      return [];
    }
  }

  calculateMatchConfidence(person, match) {
    let score = 0;
    let factors = 0;

    // Name matching (fuzzy)
    if (person.firstName && match.FirstName) {
      factors++;
      if (this.fuzzyMatch(person.firstName, match.FirstName) > 0.8) {
        score += 1;
      }
    }

    if (person.lastName && match.LastName) {
      factors++;
      if (this.fuzzyMatch(person.lastName, match.LastName) > 0.8) {
        score += 1;
      }
    }

    // Birth year matching
    if (person.birthYear && match.BirthDate) {
      factors++;
      const matchYear = match.BirthDate.split('-')[0];
      if (Math.abs(parseInt(person.birthYear) - parseInt(matchYear)) <= 2) {
        score += 1;
      }
    }

    return factors > 0 ? score / factors : 0;
  }

  fuzzyMatch(str1, str2) {
    // Simple Levenshtein-based similarity
    const s1 = str1.toLowerCase();
    const s2 = str2.toLowerCase();
    
    if (s1 === s2) return 1;
    if (s1.includes(s2) || s2.includes(s1)) return 0.9;
    
    // Levenshtein distance
    const matrix = [];
    for (let i = 0; i <= s1.length; i++) {
      matrix[i] = [i];
    }
    for (let j = 0; j <= s2.length; j++) {
      matrix[0][j] = j;
    }
    for (let i = 1; i <= s1.length; i++) {
      for (let j = 1; j <= s2.length; j++) {
        const cost = s1[i-1] === s2[j-1] ? 0 : 1;
        matrix[i][j] = Math.min(
          matrix[i-1][j] + 1,
          matrix[i][j-1] + 1,
          matrix[i-1][j-1] + cost
        );
      }
    }
    
    const maxLen = Math.max(s1.length, s2.length);
    return 1 - (matrix[s1.length][s2.length] / maxLen);
  }

  generateChangeNote(sourceType, data) {
    const templates = {
      census: `Added ${data.censusYear || ''} Census source`,
      birth: 'Added birth record source',
      death: 'Added death record source',
      marriage: 'Added marriage record source',
      default: 'Added source citation'
    };
    return templates[sourceType] || templates.default;
  }

  async applyAllCitations() {
    this.currentSession.status = 'applying';
    const results = [];

    for (const member of this.currentSession.members) {
      if (member.matchStatus === 'matched' || member.matchStatus === 'manual') {
        if (member.wikitreeId) {
          const result = await this.applyCitationToProfile(member);
          results.push(result);
          member.citationApplied = result.success;
        }
      } else if (member.matchStatus === 'create_new') {
        const result = await this.openCreateProfileForm(member);
        results.push(result);
      }
      
      // Small delay to avoid rate limiting
      await this.delay(500);
    }

    this.currentSession.status = 'complete';
    return { results, session: this.currentSession };
  }

  async applyCitationToProfile(member) {
    try {
      // Open edit page in new tab
      const editUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=${member.wikitreeId}`;
      
      const tab = await chrome.tabs.create({ url: editUrl, active: false });
      
      // Wait for page load
      await this.waitForTabLoad(tab.id);
      
      // Inject citation
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: this.injectCitationScript,
        args: [this.currentSession.citation, this.currentSession.changeNote]
      });
      
      // Close tab after a moment
      await this.delay(1000);
      await chrome.tabs.remove(tab.id);
      
      return { success: true, memberId: member.id };
    } catch (err) {
      console.error('Failed to apply citation:', err);
      return { success: false, memberId: member.id, error: err.message };
    }
  }

  // This function runs in the WikiTree page context
  injectCitationScript(citation, changeNote) {
    return new Promise((resolve) => {
      // Find the biography textarea
      const bioTextarea = document.querySelector('textarea[name="wpTextbox1"]');
      if (!bioTextarea) {
        resolve({ success: false, error: 'Biography textarea not found' });
        return;
      }

      // Find Sources section or add at end
      let bioText = bioTextarea.value;
      const sourcesMatch = bioText.match(/== ?Sources? ?==/i);
      
      if (sourcesMatch) {
        // Insert after Sources header
        const insertPos = sourcesMatch.index + sourcesMatch[0].length;
        bioText = bioText.slice(0, insertPos) + '\n' + citation + bioText.slice(insertPos);
      } else {
        // Add Sources section at end
        bioText += '\n\n== Sources ==\n' + citation;
      }
      
      bioTextarea.value = bioText;

      // Set change note
      const changeNoteInput = document.querySelector('input[name="wpSummary"]');
      if (changeNoteInput) {
        changeNoteInput.value = changeNote;
      }

      // Click save (or just prepare - depending on user preference)
      const saveButton = document.querySelector('input[name="wpSave"]');
      if (saveButton) {
        saveButton.click();
      }
      
      resolve({ success: true });
    });
  }

  async openCreateProfileForm(member) {
    const params = new URLSearchParams({
      'firstName': member.firstName || '',
      'lastName': member.lastName || '',
      'birthDate': member.birthYear || '',
      'birthLocation': member.birthPlace || ''
    });
    
    const createUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=0&${params}`;
    
    // Open but keep active so user can review
    await chrome.tabs.create({ url: createUrl, active: true });
    
    return { success: true, action: 'create_new', memberId: member.id };
  }

  waitForTabLoad(tabId) {
    return new Promise((resolve) => {
      const listener = (id, changeInfo) => {
        if (id === tabId && changeInfo.status === 'complete') {
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      };
      chrome.tabs.onUpdated.addListener(listener);
    });
  }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Initialize
const controller = new BulkSourcerController();