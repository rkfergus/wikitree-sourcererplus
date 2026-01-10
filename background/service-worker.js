// Main orchestration logic
class BulkSourcerController {
  constructor() {
    this.currentSession = null;
    this.setupMessageHandlers();
  }

  setupMessageHandlers() {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      console.log('Received message:', message.action, sender);
      this.handleMessage(message, sender).then(sendResponse).catch(err => {
        console.error('Message handler error:', err);
        sendResponse({ error: err.message });
      });
      return true;
    });
  }

  async handleMessage(message, sender) {
    switch (message.action) {
      case 'extractHousehold':
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!activeTab) {
          throw new Error('No active tab found');
        }
        return this.extractHousehold(activeTab.id);
      
      case 'startBulkSession':
        return this.startBulkSession(message.data);
      
      case 'recalculateMatches':
        return this.recalculateMatches(message.confirmedMatches, message.manualEntries);
      
      case 'applyAllCitations':
        if (message.session) {
          this.currentSession = message.session;
        }
        return this.applyAllCitations();
      
      case 'searchWikiTreeProfile':
        return this.searchWikiTreeProfile(message.person);
      
      case 'getSessionState':
        return { session: this.currentSession };
      
      case 'clearSession':
        this.currentSession = null;
        return { success: true };
      
      case 'updateSession':
        if (message.session) {
          this.currentSession = message.session;
        }
        return { session: this.currentSession };
      
      default:
        console.warn('Unknown action:', message.action);
        return { error: `Unknown action: ${message.action}` };
    }
  }

  async extractHousehold(tabId) {
    try {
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
      
      return result?.result;
    } catch (err) {
      console.error('Extraction error:', err);
      throw new Error(`Failed to extract: ${err.message}`);
    }
  }

  async detectOpenWikiTreeProfiles() {
    try {
      // Find all WikiTree profile tabs
      const tabs = await chrome.tabs.query({ url: 'https://www.wikitree.com/wiki/*' });
      console.log('Found WikiTree tabs:', tabs.length);
      
      if (tabs.length === 0) {
        return null;
      }

      // Try each tab to find one with a profile
      for (const tab of tabs) {
        try {
          // Inject the family extractor
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content/wikitree-family-extractor.js']
          });
          
          // Run extraction
          const [result] = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => {
              if (typeof window.extractWikiTreeFamily === 'function') {
                return window.extractWikiTreeFamily();
              }
              return null;
            }
          });
          
          console.log('WikiTree extraction result:', result?.result);
          
          if (result?.result?.currentProfile) {
            return result.result;
          }
        } catch (tabErr) {
          console.log('Error extracting from tab:', tab.id, tabErr);
        }
      }
      
      return null;
    } catch (err) {
      console.error('Error detecting WikiTree profiles:', err);
      return null;
    }
  }

  async startBulkSession(data) {
    const { sourceUrl, sourceType, householdMembers, citation, recordTitle, changeNote } = data;
    
    console.log('Starting bulk session with', householdMembers.length, 'members');
    
    // Check for open WikiTree profile
    const familyData = await this.detectOpenWikiTreeProfiles();
    console.log('Detected family data:', familyData);
    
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
        matchStatus: 'unmatched',
        matchConfidence: 0,
        confirmed: false,
        citationApplied: false,
        possibleMatches: []
      })),
      changeNote: changeNote || this.generateChangeNote(sourceType, data),
      status: 'matching',
      baseProfile: familyData?.currentProfile || null,
      familyMembers: familyData?.familyMembers || []
    };

    // Run initial matching
    await this.runMatching();
    
    this.currentSession.status = 'ready';
    
    return { session: this.currentSession };
  }

  async recalculateMatches(confirmedMatches = {}, manualEntries = {}) {
    if (!this.currentSession) {
      throw new Error('No active session');
    }
    
    console.log('Recalculating matches with:', confirmedMatches, manualEntries);
    
    // Apply manual entries first
    for (const [memberId, data] of Object.entries(manualEntries)) {
      const member = this.currentSession.members.find(m => m.id === memberId);
      if (member) {
        member.wikitreeId = data.wikitreeId;
        member.matchStatus = data.wikitreeId ? 'manual' : 'create_new';
        member.confirmed = data.confirmed || false;
      }
    }
    
    // Check if any confirmed match gives us a base profile we didn't have
    if (!this.currentSession.baseProfile) {
      for (const [memberId, wikitreeId] of Object.entries(confirmedMatches)) {
        if (wikitreeId) {
          // Try to fetch family data for this profile
          const familyData = await this.fetchFamilyFromAPI(wikitreeId);
          if (familyData && familyData.length > 0) {
            this.currentSession.baseProfile = wikitreeId;
            this.currentSession.familyMembers = familyData;
            console.log('Found new base profile:', wikitreeId, 'with', familyData.length, 'family members');
            break;
          }
        }
      }
    }
    
    // Re-run matching for non-confirmed members
    await this.runMatching(confirmedMatches);
    
    return { session: this.currentSession };
  }

  async fetchFamilyFromAPI(wikitreeId) {
    try {
      const response = await fetch(
        `https://api.wikitree.com/api.php?action=getPerson&key=${wikitreeId}&fields=Name,FirstName,LastNameAtBirth,LastNameCurrent,BirthDate,Parents,Children,Spouses,Siblings`
      );
      const data = await response.json();
      
      if (!data || !data[0] || !data[0].person) {
        return [];
      }
      
      const person = data[0].person;
      const familyMembers = [];
      
      // Add self
      familyMembers.push({
        wikitreeId: person.Name,
        relation: 'Self',
        firstName: person.FirstName,
        lastName: person.LastNameAtBirth || person.LastNameCurrent,
        birthDate: person.BirthDate
      });
      
      // Add parents
      if (person.Parents) {
        for (const parent of Object.values(person.Parents)) {
          familyMembers.push({
            wikitreeId: parent.Name,
            relation: 'Parent',
            firstName: parent.FirstName,
            lastName: parent.LastNameAtBirth || parent.LastNameCurrent,
            birthDate: parent.BirthDate
          });
        }
      }
      
      // Add spouse(s)
      if (person.Spouses) {
        for (const spouse of Object.values(person.Spouses)) {
          familyMembers.push({
            wikitreeId: spouse.Name,
            relation: 'Spouse',
            firstName: spouse.FirstName,
            lastName: spouse.LastNameAtBirth || spouse.LastNameCurrent,
            birthDate: spouse.BirthDate
          });
        }
      }
      
      // Add children
      if (person.Children) {
        for (const child of Object.values(person.Children)) {
          familyMembers.push({
            wikitreeId: child.Name,
            relation: 'Child',
            firstName: child.FirstName,
            lastName: child.LastNameAtBirth || child.LastNameCurrent,
            birthDate: child.BirthDate
          });
        }
      }
      
      // Add siblings
      if (person.Siblings) {
        for (const sibling of Object.values(person.Siblings)) {
          familyMembers.push({
            wikitreeId: sibling.Name,
            relation: 'Sibling',
            firstName: sibling.FirstName,
            lastName: sibling.LastNameAtBirth || sibling.LastNameCurrent,
            birthDate: sibling.BirthDate
          });
        }
      }
      
      return familyMembers;
    } catch (err) {
      console.error('Error fetching family from API:', err);
      return [];
    }
  }

  async runMatching(confirmedMatches = {}) {
    for (const member of this.currentSession.members) {
      // Skip if already confirmed
      if (confirmedMatches[member.id] || member.confirmed) {
        if (confirmedMatches[member.id]) {
          member.wikitreeId = confirmedMatches[member.id];
          member.matchStatus = member.wikitreeId ? 'matched' : 'create_new';
          member.confirmed = true;
        }
        continue;
      }
      
      let bestMatch = null;
      let bestConfidence = 0;
      const possibleMatches = [];
      
      // Try family matching first
      if (this.currentSession.familyMembers && this.currentSession.familyMembers.length > 0) {
        for (const familyMember of this.currentSession.familyMembers) {
          const score = this.calculateFamilyMatchScore(member, familyMember);
          
          if (score > 0.3) { // Lower threshold to show as possible match
            possibleMatches.push({
              id: familyMember.wikitreeId,
              displayName: `${familyMember.firstName || ''} ${familyMember.lastName || ''}`.trim(),
              confidence: score,
              source: 'family',
              relation: familyMember.relation
            });
            
            if (score > bestConfidence) {
              bestConfidence = score;
              bestMatch = familyMember.wikitreeId;
            }
          }
        }
      }
      
      // Also try API search for additional matches
      try {
        const apiMatches = await this.searchWikiTreeProfile(member);
        for (const match of apiMatches) {
          // Avoid duplicates
          if (!possibleMatches.some(p => p.id === match.id)) {
            possibleMatches.push({
              ...match,
              source: 'api'
            });
          }
        }
      } catch (err) {
        console.log('API search error for', member.name, err);
      }
      
      // Sort by confidence
      possibleMatches.sort((a, b) => b.confidence - a.confidence);
      
      // Set match status
      member.possibleMatches = possibleMatches;
      
      if (bestConfidence > 0.8) {
        member.wikitreeId = bestMatch;
        member.matchStatus = 'matched';
        member.matchConfidence = bestConfidence;
        member.matchSource = 'family';
      } else if (possibleMatches.length > 0 && possibleMatches[0].confidence > 0.5) {
        member.wikitreeId = possibleMatches[0].id;
        member.matchStatus = 'likely';
        member.matchConfidence = possibleMatches[0].confidence;
        member.matchSource = possibleMatches[0].source;
      } else if (possibleMatches.length > 0) {
        member.matchStatus = 'manual';
        member.wikitreeId = null;
      } else {
        member.matchStatus = 'create_new';
        member.wikitreeId = null;
      }
    }
  }

  async searchWikiTreeProfile(person) {
    if (!person.firstName && !person.lastName) {
      return [];
    }
    
    const searchParams = new URLSearchParams({
      action: 'searchPerson',
      fields: 'Id,Name,BirthDate,DeathDate,BirthLocation,FirstName,LastNameAtBirth,LastNameCurrent',
      FirstName: person.firstName || '',
      LastName: person.lastName || '',
      limit: '10',
      format: 'json'
    });
    
    if (person.birthYear) {
      searchParams.set('BirthDate', String(person.birthYear));
    }

    try {
      const response = await fetch(
        `https://api.wikitree.com/api.php?${searchParams}`
      );
      const data = await response.json();
      
      const matches = data[0]?.matches || data.matches || [];
      
      return matches.map(match => ({
        id: match.Name,
        displayName: `${match.FirstName || ''} ${match.LastNameAtBirth || match.LastNameCurrent || ''}`.trim(),
        birthDate: match.BirthDate,
        deathDate: match.DeathDate,
        birthLocation: match.BirthLocation,
        confidence: this.calculateMatchConfidence(person, match)
      })).filter(m => m.confidence > 0.3);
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
      const similarity = this.fuzzyMatch(person.firstName, match.FirstName);
      score += similarity;
    }

    const matchLastName = match.LastNameAtBirth || match.LastNameCurrent || '';
    if (person.lastName && matchLastName) {
      factors++;
      const similarity = this.fuzzyMatch(person.lastName, matchLastName);
      score += similarity;
    }

    if (person.birthYear && match.BirthDate) {
      factors++;
      const matchYear = parseInt(match.BirthDate.split('-')[0]);
      if (!isNaN(matchYear)) {
        const yearDiff = Math.abs(person.birthYear - matchYear);
        if (yearDiff <= 1) score += 1;
        else if (yearDiff <= 3) score += 0.7;
        else if (yearDiff <= 5) score += 0.4;
      }
    }

    return factors > 0 ? score / factors : 0;
  }

  calculateFamilyMatchScore(householdMember, familyMember) {
    let score = 0;
    let factors = 0;
    
    // Match relationship
    if (householdMember.relationship && familyMember.relation) {
      factors++;
      const hRel = householdMember.relationship.toLowerCase();
      const fRel = familyMember.relation.toLowerCase();
      
      const relationMatches = {
        'head': ['self'],
        'wife': ['spouse'],
        'husband': ['spouse'],
        'son': ['child'],
        'daughter': ['child'],
        'mother': ['parent'],
        'father': ['parent'],
        'brother': ['sibling'],
        'sister': ['sibling']
      };
      
      if (hRel === fRel || 
          (relationMatches[hRel] && relationMatches[hRel].includes(fRel))) {
        score += 1;
      } else if (fRel === 'child' && (hRel.includes('son') || hRel.includes('daughter'))) {
        score += 1;
      }
    }
    
    // Match names
    if (householdMember.firstName && familyMember.firstName) {
      factors++;
      score += this.fuzzyMatch(householdMember.firstName, familyMember.firstName);
    }
    
    if (householdMember.lastName && familyMember.lastName) {
      factors++;
      score += this.fuzzyMatch(householdMember.lastName, familyMember.lastName);
    }
    
    // Match birth year
    if (householdMember.birthYear && familyMember.birthDate) {
      factors++;
      const familyYear = parseInt(familyMember.birthDate.substring(0, 4));
      if (!isNaN(familyYear)) {
        const yearDiff = Math.abs(householdMember.birthYear - familyYear);
        if (yearDiff <= 1) score += 1;
        else if (yearDiff <= 3) score += 0.7;
        else if (yearDiff <= 5) score += 0.4;
      }
    }
    
    return factors > 0 ? score / factors : 0;
  }

  fuzzyMatch(str1, str2) {
    if (!str1 || !str2) return 0;
    
    const s1 = str1.toLowerCase().trim();
    const s2 = str2.toLowerCase().trim();
    
    if (s1 === s2) return 1;
    if (s1.includes(s2) || s2.includes(s1)) return 0.9;
    
    // Check if one is a nickname/abbreviation of the other
    const nicknames = {
      'william': ['will', 'bill', 'billy', 'wm'],
      'elizabeth': ['eliza', 'beth', 'betty', 'liz', 'lizzie'],
      'james': ['jim', 'jimmy', 'jas'],
      'john': ['jack', 'johnny', 'jno'],
      'robert': ['rob', 'bob', 'bobby'],
      'richard': ['rick', 'dick'],
      'margaret': ['maggie', 'meg', 'peggy', 'marge'],
      'catherine': ['kate', 'katie', 'kitty', 'cathy'],
      'thomas': ['tom', 'tommy', 'thos'],
      'henry': ['harry', 'hal'],
      'edward': ['ed', 'eddie', 'ted', 'teddy', 'ned'],
      'charles': ['charlie', 'chuck', 'chas'],
      'joseph': ['joe', 'joey', 'jos'],
      'george': ['geo'],
      'samuel': ['sam', 'sammy', 'saml'],
      'loveday': ['lovedy'] // From your example
    };
    
    for (const [full, nicks] of Object.entries(nicknames)) {
      if ((s1 === full && nicks.includes(s2)) || 
          (s2 === full && nicks.includes(s1)) ||
          (nicks.includes(s1) && nicks.includes(s2))) {
        return 0.85;
      }
    }
    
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
    return maxLen > 0 ? 1 - (matrix[s1.length][s2.length] / maxLen) : 1;
  }

  generateChangeNote(sourceType, data) {
    if (data.recordTitle) {
      return `Added ${data.recordTitle} source`;
    }
    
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

    // Process confirmed matches with WikiTree IDs
    const toUpdate = this.currentSession.members.filter(
      m => m.confirmed && m.wikitreeId && m.matchStatus !== 'create_new'
    );
    
    // Process confirmed new profiles
    const toCreate = this.currentSession.members.filter(
      m => m.confirmed && m.matchStatus === 'create_new'
    );

    console.log('Applying to', toUpdate.length, 'existing profiles');
    console.log('Creating', toCreate.length, 'new profiles');

    // Update existing profiles
    for (const member of toUpdate) {
      const result = await this.applyCitationToProfile(member);
      results.push(result);
      member.citationApplied = result.success;
      
      chrome.runtime.sendMessage({ 
        action: 'citationProgress', 
        memberId: member.id,
        success: result.success 
      }).catch(() => {});
      
      await this.delay(1500);
    }

    // Create new profiles
    for (const member of toCreate) {
      const result = await this.openCreateProfileForm(member);
      results.push(result);
      
      chrome.runtime.sendMessage({ 
        action: 'citationProgress', 
        memberId: member.id,
        success: result.success,
        action_type: 'create'
      }).catch(() => {});
    }

    this.currentSession.status = 'complete';
    return { results, session: this.currentSession };
  }

  async getWikiTreeNumericId(wikitreeId) {
    try {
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

  async applyCitationToProfile(member) {
    try {
      // Get numeric ID for the edit URL
      const numericId = await this.getWikiTreeNumericId(member.wikitreeId);
      if (!numericId) {
        throw new Error(`Could not get numeric ID for ${member.wikitreeId}`);
      }
      
      const editUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=${numericId}`;
      console.log('Opening edit URL:', editUrl);
      
      const tab = await chrome.tabs.create({ url: editUrl, active: false });
      
      await this.waitForTabLoad(tab.id);
      await this.delay(1000);
      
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
          bioTextarea.dispatchEvent(new Event('change', { bubbles: true }));
          bioTextarea.dispatchEvent(new Event('input', { bubbles: true }));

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
      
      if (result?.result?.saved) {
        await this.delay(2000);
      }
      
      await chrome.tabs.remove(tab.id);
      
      return { 
        success: result?.result?.success || false, 
        memberId: member.id,
        wikitreeId: member.wikitreeId
      };
    } catch (err) {
      console.error('Failed to apply citation:', err);
      return { success: false, memberId: member.id, error: err.message };
    }
  }

  async openCreateProfileForm(member) {
    const params = new URLSearchParams();
    
    if (member.firstName) params.set('FirstName', member.firstName);
    if (member.middleName) params.set('MiddleName', member.middleName);
    if (member.lastName) params.set('LastNameAtBirth', member.lastName);
    if (member.birthYear) params.set('BirthDate', String(member.birthYear));
    if (member.birthPlace) params.set('BirthLocation', member.birthPlace);
    if (member.gender) {
      const gender = member.gender.toLowerCase();
      if (gender === 'm' || gender === 'male') {
        params.set('Gender', 'Male');
      } else if (gender === 'f' || gender === 'female') {
        params.set('Gender', 'Female');
      }
    }
    
    const createUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=0&${params}`;
    console.log('Opening create URL:', createUrl);
    
    await chrome.tabs.create({ url: createUrl, active: true });
    
    return { 
      success: true, 
      action: 'create_new', 
      memberId: member.id,
      name: member.name
    };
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
}

// Initialize
const controller = new BulkSourcerController();
console.log('WikiTree Bulk Sourcer service worker initialized');