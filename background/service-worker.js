
// Main orchestration logic
class BulkSourcerController {
  constructor() {
    this.currentSession = null;
    this.setupMessageHandlers();
  }

  // Add this method to BulkSourcerController class
async requestCitationFromSourcer(tabId) {
  try {
    // First, check if WikiTree Sourcer is installed
    // You'll need to replace this with the actual extension ID from WikiTree Sourcer
    const WIKITREE_SOURCER_ID = 'YOUR_WIKITREE_SOURCER_EXTENSION_ID_HERE';
    
    // Try to send a message to WikiTree Sourcer
    const response = await chrome.runtime.sendMessage(
      WIKITREE_SOURCER_ID,
      {
        action: 'buildCitation',
        tabId: tabId
      }
    );
    
    if (response && response.citation) {
      console.log('Got citation from WikiTree Sourcer:', response.citation);
      return response.citation;
    }
  } catch (err) {
    console.log('WikiTree Sourcer not available or not responding:', err);
  }
  
  return null;
}

// Update extractHousehold method
async extractHousehold(tabId) {
  try {
    // First, try to get citation from WikiTree Sourcer
    const sourcerCitation = await this.requestCitationFromSourcer(tabId);
    
    // Inject and run extraction
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/extractor.js']
    });
    
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        if (typeof window.bulkSourcerExtract === 'function') {
          return window.bulkSourcerExtract();
        }
        return null;
      }
    });
    
    const extractedData = result?.result;
    if (extractedData && sourcerCitation) {
      extractedData.citation = sourcerCitation;
    }
    
    return extractedData;
  } catch (err) {
    console.error('Extraction error:', err);
    throw new Error(`Failed to extract: ${err.message}`);
  }
}

  setupMessageHandlers() {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      this.handleMessage(message, sender).then(sendResponse).catch(err => {
        console.error('Message handler error:', err);
        sendResponse({ error: err.message });
      });
      return true; // Keep channel open for async response
    });
  }

  async handleMessage(message, sender) {
    console.log('Received message:', message.action, sender);
    
    switch (message.action) {
      case 'extractHousehold':
        // Get the active tab since sender.tab is undefined from popup
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!activeTab) {
          throw new Error('No active tab found');
        }
        return this.extractHousehold(activeTab.id);
      
      case 'startBulkSession':
        return this.startBulkSession(message.data);
      
      case 'applyAllCitations':
        return this.applyAllCitations();
      
      case 'searchWikiTreeProfile':
        return this.searchWikiTreeProfile(message.person);
      
      case 'getSessionState':
        return { session: this.currentSession };
      
      case 'clearSession':
        this.currentSession = null;
        return { success: true };
      
      default:
        console.warn('Unknown action:', message.action);
        return { error: 'Unknown action' };
    }
  }

  async extractHousehold(tabId) {
    try {
      // First, inject the extraction script if not already present
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content/extractor.js']
      });
      
      // Then run the extraction
      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          if (typeof window.bulkSourcerExtract === 'function') {
            return window.bulkSourcerExtract();
          }
          return null;
        }
      });
      
      return result?.result;
    } catch (err) {
      console.error('Extraction error:', err);
      throw new Error(`Failed to extract: ${err.message}`);
    }
  }

  async startBulkSession(data) {
    const { sourceUrl, sourceType, householdMembers, citation, censusYear } = data;
    
    this.currentSession = {
      id: Date.now(),
      sourceUrl,
      sourceType,
      citation,
      members: householdMembers.map((member, index) => ({
        ...member,
        id: member.id || `member-${index}`,
        wikitreeId: null,
        matchStatus: 'pending',
        matchConfidence: 0,
        citationApplied: false
      })),
      changeNote: this.generateChangeNote(sourceType, data),
      status: 'matching'
    };

    // Auto-match profiles
    await this.autoMatchProfiles();
    
    return { session: this.currentSession };
  }

  buildFallbackCitation(url, sourceType, year) {
    // Fallback citation builder if WikiTree Sourcer isn't available
    const date = new Date().toLocaleDateString('en-US', { 
      year: 'numeric', 
      month: 'long', 
      day: 'numeric' 
    });
    
    const siteName = url.includes('familysearch') ? 'FamilySearch' : 
                     url.includes('ancestry') ? 'Ancestry.com' : 'Unknown Source';
    
    const typeLabels = {
      census: `${year || ''} Census`,
      birth: 'Birth Record',
      death: 'Death Record',
      marriage: 'Marriage Record',
      unknown: 'Historical Record'
    };
    
    const recordType = typeLabels[sourceType] || typeLabels.unknown;
    
    return `* '''${recordType}''': ${siteName}, [${url} ${recordType}]. Accessed ${date}.`;
  }

  async autoMatchProfiles() {
    // Simplified matching for testing
    for (const member of this.currentSession.members) {
      try {
        const matches = await this.searchWikiTreeProfile(member);
        
        if (matches.length === 1 && matches[0].confidence > 0.8) {
          member.wikitreeId = matches[0].id;
          member.matchStatus = 'matched';
          member.matchConfidence = matches[0].confidence;
          member.possibleMatches = matches;
        } else if (matches.length > 0) {
          member.possibleMatches = matches;
          member.matchStatus = 'manual';
        } else {
          member.matchStatus = 'create_new';
          member.possibleMatches = [];
        }
      } catch (err) {
        console.error('Match error for', member.name, err);
        member.matchStatus = 'manual';
        member.possibleMatches = [];
      }
    }
    
    this.currentSession.status = 'ready';
  }

  async searchWikiTreeProfile(person) {
    const searchParams = new URLSearchParams({
      action: 'searchPerson',
      fields: 'Id,Name,BirthDate,DeathDate,BirthLocation,FirstName,LastNameAtBirth,LastNameCurrent',
      FirstName: person.firstName || '',
      LastName: person.lastName || '',
      BirthDate: person.birthYear ? String(person.birthYear) : '',
      limit: '10',
      format: 'json'
    });

    try {
      const response = await fetch(
        `https://api.wikitree.com/api.php?${searchParams}`
      );
      const data = await response.json();
      
      // WikiTree API returns results in a specific format
      const matches = data[0]?.matches || data.matches || [];
      
      return matches.map(match => ({
        id: match.Name,
        displayName: `${match.FirstName || ''} ${match.LastNameAtBirth || match.LastNameCurrent || ''}`.trim(),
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

    if (person.firstName && match.FirstName) {
      factors++;
      if (this.fuzzyMatch(person.firstName, match.FirstName) > 0.8) {
        score += 1;
      }
    }

    const matchLastName = match.LastNameAtBirth || match.LastNameCurrent || '';
    if (person.lastName && matchLastName) {
      factors++;
      if (this.fuzzyMatch(person.lastName, matchLastName) > 0.8) {
        score += 1;
      }
    }

    if (person.birthYear && match.BirthDate) {
      factors++;
      const matchYear = match.BirthDate.split('-')[0];
      if (matchYear && Math.abs(parseInt(person.birthYear) - parseInt(matchYear)) <= 2) {
        score += 1;
      }
    }

    return factors > 0 ? score / factors : 0;
  }

  fuzzyMatch(str1, str2) {
    const s1 = str1.toLowerCase().trim();
    const s2 = str2.toLowerCase().trim();
    
    if (s1 === s2) return 1;
    if (s1.includes(s2) || s2.includes(s1)) return 0.9;
    
    // Simple Levenshtein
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
    return maxLen > 0 ? 1 - (matrix[s1.length][s2.length] / maxLen) : 1;
  }

  generateChangeNote(sourceType, data) {
    const year = data.censusYear || '';
    const templates = {
      census: `Added ${year} Census source`.trim(),
      birth: 'Added birth record source',
      death: 'Added death record source',
      marriage: 'Added marriage record source',
      default: 'Added source citation'
    };
    return templates[sourceType] || templates.default;
  }

  async applyAllCitations() {
    if (!this.currentSession) {
      throw new Error('No active session');
    }
    
    this.currentSession.status = 'applying';
    const results = [];

    const membersToProcess = this.currentSession.members.filter(
      m => m.wikitreeId && (m.matchStatus === 'matched' || m.matchStatus === 'manual')
    );

    for (const member of membersToProcess) {
      const result = await this.applyCitationToProfile(member);
      results.push(result);
      member.citationApplied = result.success;
      
      // Notify popup of progress
      chrome.runtime.sendMessage({ 
        action: 'citationProgress', 
        memberId: member.id,
        success: result.success 
      }).catch(() => {}); // Ignore if popup closed
      
      // Delay to avoid rate limiting
      await this.delay(1000);
    }

    // Handle create_new profiles
    const newProfiles = this.currentSession.members.filter(m => m.matchStatus === 'create_new');
    for (const member of newProfiles) {
      const result = await this.openCreateProfileForm(member);
      results.push(result);
    }

    this.currentSession.status = 'complete';
    return { results, session: this.currentSession };
  }

  async applyCitationToProfile(member) {
    try {
          // Get numeric ID for the edit URL
          const numericId = await this.getWikiTreeNumericId(member.wikitreeId);
          if (!numericId) {
            throw new Error(`Could not get numeric ID for ${member.wikitreeId}`);
          }
    
    const editUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=${numericId}`;
    
    const tab = await chrome.tabs.create({ url: editUrl, active: false });
    
      
      await this.waitForTabLoad(tab.id);
      
      // Additional wait for page to fully render
      await this.delay(500);
      
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (citation, changeNote) => {
          const bioTextarea = document.querySelector('textarea[name="wpTextbox1"]');
          if (!bioTextarea) {
            return { success: false, error: 'Biography textarea not found' };
          }

          let bioText = bioTextarea.value;
          const sourcesMatch = bioText.match(/== ?Sources? ?==/i);
          
          if (sourcesMatch) {
            const insertPos = sourcesMatch.index + sourcesMatch[0].length;
            bioText = bioText.slice(0, insertPos) + '\n' + citation + bioText.slice(insertPos);
          } else {
            bioText += '\n\n== Sources ==\n' + citation;
          }
          
          bioTextarea.value = bioText;
          
          // Trigger change event so WikiTree knows it changed
          bioTextarea.dispatchEvent(new Event('change', { bubbles: true }));

          const changeNoteInput = document.querySelector('input[name="wpSummary"]');
          if (changeNoteInput) {
            changeNoteInput.value = changeNote;
          }

          const saveButton = document.querySelector('input[name="wpSave"]');
          if (saveButton) {
            saveButton.click();
            return { success: true, saved: true };
          }
          
          return { success: true, saved: false };
        },
        args: [this.currentSession.citation, this.currentSession.changeNote]
      });
      
      // Wait for save to complete
      if (result?.result?.saved) {
        await this.delay(2000);
      }
      
      await chrome.tabs.remove(tab.id);
      
      return { success: result?.result?.success || false, memberId: member.id };
    } catch (err) {
      console.error('Failed to apply citation:', err);
      return { success: false, memberId: member.id, error: err.message };
    }
  }

  async openCreateProfileForm(member) {
    const params = new URLSearchParams({
      'FirstName': member.firstName || '',
      'LastNameAtBirth': member.lastName || '',
      'BirthDate': member.birthYear ? String(member.birthYear) : '',
      'BirthLocation': member.birthPlace || ''
    });
    
    const createUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=0&${params}`;
    
    await chrome.tabs.create({ url: createUrl, active: true });
    
    return { success: true, action: 'create_new', memberId: member.id };
  }

  waitForTabLoad(tabId) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        reject(new Error('Tab load timeout'));
      }, 30000);
      
      const listener = (id, changeInfo) => {
        if (id === tabId && changeInfo.status === 'complete') {
          clearTimeout(timeout);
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

  // Add these methods to BulkSourcerController class

async detectCurrentWikiTreeProfile() {
  // Check if any WikiTree profile page is open
  const tabs = await chrome.tabs.query({ url: 'https://www.wikitree.com/wiki/*' });
  
  if (tabs.length > 0) {
    // Use the first WikiTree tab found
    const wikiTreeTab = tabs[0];
    
    // Inject family extractor
    await chrome.scripting.executeScript({
      target: { tabId: wikiTreeTab.id },
      files: ['content/wikitree-family-extractor.js']
    });
    
    // Extract family data
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: wikiTreeTab.id },
      func: () => window.extractWikiTreeFamily ? window.extractWikiTreeFamily() : null
    });
    
    return result?.result;
  }
  
  return null;
}

async enhancedProfileMatching(householdMembers, familyData) {
  const matchedMembers = [];
  
  for (const member of householdMembers) {
    let match = null;
    let confidence = 0;
    
    // First, try to match with family members if we have family data
    if (familyData && familyData.familyMembers) {
      for (const familyMember of familyData.familyMembers) {
        const matchScore = this.calculateFamilyMatchScore(member, familyMember);
        
        if (matchScore > confidence) {
          confidence = matchScore;
          match = {
            wikitreeId: familyMember.wikitreeId,
            source: 'family',
            confidence: matchScore,
            familyRelation: familyMember.relation
          };
        }
      }
    }
    
    // If high confidence match from family, use it
    if (match && confidence > 0.8) {
      member.wikitreeId = match.wikitreeId;
      member.matchStatus = 'matched';
      member.matchConfidence = confidence;
      member.matchSource = 'family';
    } else {
      // Fall back to API search
      const apiMatches = await this.searchWikiTreeProfile(member);
      
      if (apiMatches.length === 1 && apiMatches[0].confidence > 0.7) {
        member.wikitreeId = apiMatches[0].id;
        member.matchStatus = 'matched';
        member.matchConfidence = apiMatches[0].confidence;
        member.matchSource = 'api';
      } else if (apiMatches.length > 0) {
        member.possibleMatches = apiMatches;
        member.matchStatus = 'manual';
        
        // If we had a family match with lower confidence, include it
        if (match) {
          member.possibleMatches.unshift({
            id: match.wikitreeId,
            displayName: `${match.wikitreeId} (from family group)`,
            confidence: match.confidence,
            source: 'family'
          });
        }
      } else {
        member.matchStatus = 'create_new';
      }
    }
    
    matchedMembers.push(member);
  }
  
  return matchedMembers;
}

calculateFamilyMatchScore(householdMember, familyMember) {
  let score = 0;
  let factors = 0;
  
  // Match relationship
  if (householdMember.relationship && familyMember.relation) {
    factors++;
    const hRel = householdMember.relationship.toLowerCase();
    const fRel = familyMember.relation.toLowerCase();
    
    if (hRel === fRel || 
        (hRel === 'head' && fRel === 'self') ||
        (hRel === 'wife' && fRel === 'spouse') ||
        (hRel === 'husband' && fRel === 'spouse') ||
        (hRel === 'son' && fRel === 'child') ||
        (hRel === 'daughter' && fRel === 'child')) {
      score += 1;
    }
  }
  
  // Match names
  if (householdMember.firstName && familyMember.firstName) {
    factors++;
    if (this.fuzzyMatch(householdMember.firstName, familyMember.firstName) > 0.8) {
      score += 1;
    }
  }
  
  if (householdMember.lastName && familyMember.lastName) {
    factors++;
    if (this.fuzzyMatch(householdMember.lastName, familyMember.lastName) > 0.8) {
      score += 1;
    }
  }
  
  // Match birth year if available
  if (householdMember.birthYear && familyMember.birthDate) {
    factors++;
    const familyYear = parseInt(familyMember.birthDate.substring(0, 4));
    if (Math.abs(householdMember.birthYear - familyYear) <= 2) {
      score += 1;
    }
  }
  
  return factors > 0 ? score / factors : 0;
}

// Update startBulkSession to use enhanced matching
async startBulkSession(data) {
  const { sourceUrl, sourceType, householdMembers, citation, recordTitle } = data;
  
  // Check for open WikiTree profile
  const familyData = await this.detectCurrentWikiTreeProfile();
  
  this.currentSession = {
    id: Date.now(),
    sourceUrl,
    sourceType,
    citation,
    recordTitle,
    members: householdMembers.map((member, index) => ({
      ...member,
      id: member.id || `member-${index}`,
      wikitreeId: null,
      matchStatus: 'pending',
      matchConfidence: 0,
      citationApplied: false
    })),
    changeNote: data.changeNote || this.generateChangeNote(sourceType, data),
    status: 'matching',
    baseProfile: familyData?.currentProfile || null
  };

  // If we found a WikiTree profile, mark the head of household
  if (familyData?.currentProfile) {
    // Try to identify head of household
    const headMember = this.currentSession.members.find(m => 
      m.relationship?.toLowerCase() === 'head' || 
      m.relationship?.toLowerCase() === 'self' ||
      (!m.relationship && this.currentSession.members.indexOf(m) === 0)
    );
    
    if (headMember) {
      headMember.wikitreeId = familyData.currentProfile;
      headMember.matchStatus = 'matched';
      headMember.matchConfidence = 1;
      headMember.matchSource = 'current_tab';
    }
  }

  // Enhanced matching with family data
  this.currentSession.members = await this.enhancedProfileMatching(
    this.currentSession.members,
    familyData
  );
  
  this.currentSession.status = 'ready';
  
  return { session: this.currentSession };
}


// Add this method to BulkSourcerController class
async getWikiTreeNumericId(wikitreeId) {
  try {
    // Use WikiTree API to get the numeric ID
    const response = await fetch(
      `https://api.wikitree.com/api.php?action=getPerson&key=${wikitreeId}&fields=Id`
    );
    const data = await response.json();
    
    if (data && data[0] && data[0].person) {
      return data[0].person.Id;
    }
  } catch (err) {
    console.error('Failed to get numeric ID for', wikitreeId, err);
  }
  return null;
}

}

// Initialize
const controller = new BulkSourcerController();