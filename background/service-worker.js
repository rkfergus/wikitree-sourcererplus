// Main orchestration logic
class BulkSourcerController {
  constructor() {
    this.currentSession = null;
    this.setupMessageHandlers();
    this.apiRetryDelay = 2000;
    this.maxRetries = 3;
  }

  setupMessageHandlers() {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      console.log('Received message:', message.action);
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
        return this.recalculateMatches(message.members);
      
      case 'applyAllCitations':
        return this.applyAllCitations(message.members, message.changeNote, message.citation);
      
      case 'retryFailed':
        return this.retryFailed(message.failedMembers, message.changeNote, message.citation);
      
      case 'getSessionState':
        return { session: this.currentSession };
      
      case 'updateSession':
        this.currentSession = message.session;
        return { success: true };
      
      case 'clearSession':
        this.currentSession = null;
        return { success: true };
      
      default:
        console.warn('Unknown action:', message.action);
        return { error: `Unknown action: ${message.action}` };
    }
  }

  // API call with retry logic
  async apiCall(url, retries = this.maxRetries) {
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const separator = url.includes('?') ? '&' : '?';
        const fullUrl = `${url}${separator}appId=Sourcerer+`;
        
        const response = await fetch(fullUrl);
        
        if (response.status === 429) {
          console.log(`Rate limited (attempt ${attempt}/${retries}), waiting...`);
          if (attempt < retries) {
            await this.delay(this.apiRetryDelay * attempt);
            continue;
          }
          throw new Error('Rate limited by WikiTree API');
        }
        
        if (!response.ok) {
          throw new Error(`API error: ${response.status}`);
        }
        
        return await response.json();
      } catch (err) {
        if (attempt === retries) {
          throw err;
        }
        console.log(`API call failed (attempt ${attempt}/${retries}):`, err.message);
        await this.delay(this.apiRetryDelay * attempt);
      }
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

  async detectBestWikiTreeProfile(householdMembers) {
    try {
      // Get tabs only from current window
      const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const currentWindowId = currentTab?.windowId;
      
      const tabs = await chrome.tabs.query({ 
        url: 'https://www.wikitree.com/wiki/*',
        windowId: currentWindowId
      });
      
      console.log('Found WikiTree tabs in current window:', tabs.length);
      
      if (tabs.length === 0) {
        return null;
      }

      // Get the primary last name from household (usually head of household)
      const primaryLastName = householdMembers[0]?.lastName?.toLowerCase() || '';
      console.log('Looking for profiles matching last name:', primaryLastName);

      let bestMatch = null;
      let bestScore = -1;

      for (const tab of tabs) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content/wikitree-family-extractor.js']
          });
          
          const [result] = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => window.extractWikiTreeFamily?.()
          });
          
          const data = result?.result;
          if (!data?.currentProfile) continue;
          
          // Score this profile based on last name match
          let score = 0;
          
          // Check if the profile's last name matches
          const profileLastName = data.currentProfile.split('-')[0]?.toLowerCase() || '';
          if (profileLastName === primaryLastName) {
            score += 10;
          }
          
          // Check family members for last name matches
          const familyLastNameMatches = data.familyMembers?.filter(fm => {
            const fmLastName = fm.lastName?.toLowerCase() || fm.wikitreeId?.split('-')[0]?.toLowerCase() || '';
            return fmLastName === primaryLastName;
          }).length || 0;
          score += familyLastNameMatches;
          
          console.log(`Profile ${data.currentProfile} score: ${score}`);
          
          if (score > bestScore) {
            bestScore = score;
            bestMatch = data;
          }
        } catch (tabErr) {
          console.log('Error checking tab:', tab.id, tabErr);
        }
      }
      
      console.log('Best matching profile:', bestMatch?.currentProfile, 'score:', bestScore);
      return bestMatch;
    } catch (err) {
      console.error('Error detecting WikiTree profiles:', err);
      return null;
    }
  }

  async startBulkSession(data) {
    const { sourceUrl, sourceType, householdMembers, citation, recordTitle, changeNote } = data;
    
    console.log('Starting bulk session with', householdMembers.length, 'members');
    
    // Detect best matching WikiTree profile
    const familyData = await this.detectBestWikiTreeProfile(householdMembers);
    console.log('Detected family data:', familyData);
    
    this.currentSession = {
      id: Date.now(),
      sourceUrl,
      sourceType,
      citation,
      recordTitle,
      changeNote: changeNote || recordTitle || 'Added source',
      members: householdMembers.map((member, index) => ({
        ...member,
        id: member.id || `member-${index}`,
        wikitreeId: null,
        matchStatus: 'unmatched',
        matchConfidence: 0,
        matchSource: null,
        locked: false,
        citationApplied: false,
        error: null,
        possibleMatches: []
      })),
      status: 'matching',
      baseProfile: familyData?.currentProfile || null,
      familyMembers: familyData?.familyMembers || [],
      allFamilyMembers: familyData?.familyMembers || [] // Combined from all confirmed profiles
    };

    // Run initial matching
    await this.runMatching();
    
    this.currentSession.status = 'ready';
    
    return { session: this.currentSession };
  }

  async recalculateMatches(updatedMembers) {
    if (!this.currentSession) {
      throw new Error('No active session');
    }
    
    console.log('Recalculating matches...');
    
    // Update session members with any user changes (preserving locked status)
    if (updatedMembers) {
      this.currentSession.members = updatedMembers;
    }
    
    // Gather all WikiTree IDs from locked members
    const lockedProfiles = this.currentSession.members
      .filter(m => m.locked && m.wikitreeId)
      .map(m => m.wikitreeId);
    
    console.log('Locked profiles:', lockedProfiles);
    
    // Fetch family data for all locked profiles using getPeople API
    if (lockedProfiles.length > 0) {
      try {
        const familyData = await this.fetchFamiliesFromAPI(lockedProfiles);
        this.currentSession.allFamilyMembers = familyData;
        console.log('Fetched family data for', familyData.length, 'family members');
      } catch (err) {
        console.error('Error fetching family data:', err);
      }
    }
    
    // Re-run matching for unlocked members
    await this.runMatching();
    
    return { session: this.currentSession };
  }

  async fetchFamiliesFromAPI(wikitreeIds) {
    if (wikitreeIds.length === 0) return [];
    
    try {
      // Use getPeople API to fetch multiple profiles at once
      const keys = wikitreeIds.join(',');
      const data = await this.apiCall(
        `https://api.wikitree.com/api.php?action=getPeople&keys=${encodeURIComponent(keys)}&fields=Name,FirstName,LastNameAtBirth,LastNameCurrent,BirthDate,Parents,Children,Spouses,Siblings,Id`
      );
      
      if (!data || !data[0]?.people) {
        return [];
      }
      
      const allFamily = [];
      const seenIds = new Set();
      
      for (const [personId, person] of Object.entries(data[0].people)) {
        if (!person || person.Name === undefined) continue;
        
        // Add the person themselves
        if (!seenIds.has(person.Name)) {
          seenIds.add(person.Name);
          allFamily.push({
            wikitreeId: person.Name,
            numericId: person.Id,
            relation: 'Self',
            firstName: person.FirstName || '',
            lastName: person.LastNameAtBirth || person.LastNameCurrent || '',
            birthDate: person.BirthDate || ''
          });
        }
        
        // Add family members
        const familyGroups = [
          { data: person.Parents, relation: 'Parent' },
          { data: person.Spouses, relation: 'Spouse' },
          { data: person.Children, relation: 'Child' },
          { data: person.Siblings, relation: 'Sibling' }
        ];
        
        for (const group of familyGroups) {
          if (!group.data) continue;
          
          for (const [id, fm] of Object.entries(group.data)) {
            if (!fm || !fm.Name || seenIds.has(fm.Name)) continue;
            
            seenIds.add(fm.Name);
            allFamily.push({
              wikitreeId: fm.Name,
              numericId: fm.Id,
              relation: group.relation,
              firstName: fm.FirstName || '',
              lastName: fm.LastNameAtBirth || fm.LastNameCurrent || '',
              birthDate: fm.BirthDate || ''
            });
          }
        }
      }
      
      return allFamily;
    } catch (err) {
      console.error('Error fetching families from API:', err);
      return [];
    }
  }

  async runMatching() {
    const familyMembers = this.currentSession.allFamilyMembers || [];
    
    for (const member of this.currentSession.members) {
      // Skip locked members
      if (member.locked) {
        console.log('Skipping locked member:', member.name);
        continue;
      }
      
      // Reset for recalculation
      member.possibleMatches = [];
      member.matchConfidence = 0;
      
      let bestMatch = null;
      let bestConfidence = 0;
      const possibleMatches = [];
      
      // Match against all family members
      for (const familyMember of familyMembers) {
        const score = this.calculateFamilyMatchScore(member, familyMember);
        
        if (score > 0.3) {
          const match = {
            id: familyMember.wikitreeId,
            numericId: familyMember.numericId,
            displayName: `${familyMember.firstName} ${familyMember.lastName}`.trim(),
            confidence: score,
            source: 'family',
            relation: familyMember.relation,
            birthDate: familyMember.birthDate
          };
          
          possibleMatches.push(match);
          
          if (score > bestConfidence) {
            bestConfidence = score;
            bestMatch = match;
          }
        }
      }
      
      // Sort by confidence
      possibleMatches.sort((a, b) => b.confidence - a.confidence);
      member.possibleMatches = possibleMatches;
      
      // Set match status based on best match
      if (bestMatch && bestConfidence > 0.8) {
        member.wikitreeId = bestMatch.id;
        member.numericId = bestMatch.numericId;
        member.matchStatus = 'auto';
        member.matchConfidence = bestConfidence;
        member.matchSource = 'family';
      } else if (possibleMatches.length > 0) {
        member.matchStatus = 'manual';
        member.wikitreeId = null;
        member.numericId = null;
      } else {
        member.matchStatus = 'unmatched';
        member.wikitreeId = null;
        member.numericId = null;
      }
    }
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
        'sister': ['sibling'],
        'lodger': [],
        'boarder': [],
        'servant': [],
        'visitor': []
      };
      
      if (hRel === fRel || 
          (relationMatches[hRel] && relationMatches[hRel].includes(fRel))) {
        score += 1;
      }
    }
    
    // Match first name
    if (householdMember.firstName && familyMember.firstName) {
      factors++;
      score += this.fuzzyMatch(householdMember.firstName, familyMember.firstName);
    }
    
    // Match last name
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
        else if (yearDiff <= 10) score += 0.2;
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
    
    // Nickname matching
    const nicknames = {
      'william': ['will', 'bill', 'billy', 'wm', 'willie'],
      'elizabeth': ['eliza', 'beth', 'betty', 'liz', 'lizzie', 'eliz', 'bessie'],
      'james': ['jim', 'jimmy', 'jas', 'jamie'],
      'john': ['jack', 'johnny', 'jno', 'jon'],
      'robert': ['rob', 'bob', 'bobby', 'robbie', 'robt'],
      'richard': ['rick', 'dick', 'richie', 'rich'],
      'margaret': ['maggie', 'meg', 'peggy', 'marge', 'margie', 'marg'],
      'catherine': ['kate', 'katie', 'kitty', 'cathy', 'katy', 'katherine', 'katharine'],
      'thomas': ['tom', 'tommy', 'thos'],
      'henry': ['harry', 'hal', 'hank'],
      'edward': ['ed', 'eddie', 'ted', 'teddy', 'ned', 'edw'],
      'charles': ['charlie', 'chuck', 'chas'],
      'joseph': ['joe', 'joey', 'jos'],
      'george': ['geo'],
      'samuel': ['sam', 'sammy', 'saml'],
      'loveday': ['lovedy'],
      'ellen': ['ellie', 'ella', 'helen', 'nellie'],
      'jane': ['jenny', 'jean', 'janie'],
      'mary': ['marie', 'molly', 'polly', 'maria', 'mamie'],
      'ann': ['anna', 'anne', 'annie', 'nan', 'nancy'],
      'sarah': ['sally', 'sara', 'sadie'],
      'frances': ['fanny', 'frannie', 'frank'],
      'amelia': ['amy', 'milly', 'millie', 'emily']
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

  async applyAllCitations(members, changeNote, citation) {
    console.log('Applying citations...');
    
    const results = [];
    
    // Process locked members with WikiTree IDs (updates)
    const toUpdate = members.filter(m => m.locked && m.wikitreeId && m.matchStatus !== 'new');
    
    // Process locked members marked as new
    const toCreate = members.filter(m => m.locked && m.matchStatus === 'new');

    console.log('Updating', toUpdate.length, 'profiles');
    console.log('Creating', toCreate.length, 'new profiles');

    // Update existing profiles
    for (const member of toUpdate) {
      const result = await this.applyCitationToProfile(member, changeNote, citation);
      results.push(result);
      
      chrome.runtime.sendMessage({ 
        action: 'citationProgress', 
        memberId: member.id,
        success: result.success,
        error: result.error
      }).catch(() => {});
      
      await this.delay(1000);
    }

    // Create new profiles
    for (const member of toCreate) {
      const result = await this.openCreateProfileForm(member);
      results.push(result);
      
      chrome.runtime.sendMessage({ 
        action: 'citationProgress', 
        memberId: member.id,
        success: result.success,
        actionType: 'create'
      }).catch(() => {});
    }

    return { results };
  }

  async retryFailed(failedMembers, changeNote, citation) {
    console.log('Retrying', failedMembers.length, 'failed members');
    
    const results = [];
    
    for (const member of failedMembers) {
      if (member.matchStatus === 'new') {
        const result = await this.openCreateProfileForm(member);
        results.push(result);
      } else if (member.wikitreeId) {
        const result = await this.applyCitationToProfile(member, changeNote, citation);
        results.push(result);
      }
      
      chrome.runtime.sendMessage({ 
        action: 'citationProgress', 
        memberId: member.id,
        success: results[results.length - 1]?.success,
        error: results[results.length - 1]?.error
      }).catch(() => {});
      
      await this.delay(1500);
    }
    
    return { results };
  }

  async getNumericId(wikitreeId, existingNumericId = null) {
    // Use existing if we have it
    if (existingNumericId) {
      return existingNumericId;
    }
    
    try {
      const data = await this.apiCall(
        `https://api.wikitree.com/api.php?action=getPerson&key=${encodeURIComponent(wikitreeId)}&fields=Id`
      );
      
      if (data?.[0]?.person?.Id) {
        return data[0].person.Id;
      }
      
      throw new Error('Profile not found');
    } catch (err) {
      console.error('Failed to get numeric ID for', wikitreeId, err);
      throw err;
    }
  }

  async applyCitationToProfile(member, changeNote, citation) {
    try {
      // Get numeric ID
      const numericId = await this.getNumericId(member.wikitreeId, member.numericId);
      
      const editUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=${numericId}`;
      console.log('Opening edit URL:', editUrl);
      
      const tab = await chrome.tabs.create({ url: editUrl, active: false });
      
      await this.waitForTabLoad(tab.id);
      await this.delay(800);
      
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (citationText, changeNoteText) => {
          const bioTextarea = document.querySelector('textarea[name="wpTextbox1"]');
          if (!bioTextarea) {
            return { success: false, error: 'Biography textarea not found' };
          }

          let bioText = bioTextarea.value;
          const sourcesMatch = bioText.match(/== ?Sources? ?==/i);
          
          if (sourcesMatch) {
            const insertPos = sourcesMatch.index + sourcesMatch[0].length;
            bioText = bioText.slice(0, insertPos) + '\n' + citationText + bioText.slice(insertPos);
          } else {
            bioText += '\n\n== Sources ==\n' + citationText;
          }
          
          bioTextarea.value = bioText;
          bioTextarea.dispatchEvent(new Event('change', { bubbles: true }));
          bioTextarea.dispatchEvent(new Event('input', { bubbles: true }));

          const changeNoteInput = document.querySelector('input[name="wpSummary"]');
          if (changeNoteInput) {
            changeNoteInput.value = changeNoteText;
          }

          const saveButton = document.querySelector('input[name="wpSave"]');
          if (saveButton) {
            saveButton.click();
            return { success: true, saved: true };
          }
          
          return { success: true, saved: false, error: 'Save button not found' };
        },
        args: [citation, changeNote]
      });
      
      if (result?.result?.saved) {
        await this.delay(2000);
      }
      
      await chrome.tabs.remove(tab.id);
      
      return { 
        success: result?.result?.success || false, 
        memberId: member.id,
        wikitreeId: member.wikitreeId,
        error: result?.result?.error
      };
    } catch (err) {
      console.error('Failed to apply citation:', err);
      return { 
        success: false, 
        memberId: member.id, 
        wikitreeId: member.wikitreeId,
        error: err.message 
      };
    }
  }

  async openCreateProfileForm(member) {
    try {
      // We need a parent profile to add a child to
      // Find the head of household from locked members
      const headMember = this.currentSession?.members?.find(m => 
        m.locked && m.wikitreeId && 
        (m.relationship?.toLowerCase() === 'head' || m.relationship?.toLowerCase() === 'self')
      );
      
      let createUrl;
      
      if (headMember) {
        // Get numeric ID for head of household
        const parentNumericId = await this.getNumericId(headMember.wikitreeId, headMember.numericId);
        
        // Determine relationship
        const rel = member.relationship?.toLowerCase() || '';
        let who = 'child'; // default
        
        if (rel === 'wife' || rel === 'husband' || rel === 'spouse') {
          who = 'spouse';
        } else if (rel === 'father' || rel === 'mother' || rel === 'parent') {
          who = 'parent';
        } else if (rel === 'brother' || rel === 'sister' || rel === 'sibling') {
          who = 'sibling';
        }
        
        createUrl = `https://www.wikitree.com/index.php?title=Special:EditFamily&u=${parentNumericId}&who=${who}`;
      } else {
        // No parent profile, use standalone creation
        const params = new URLSearchParams();
        if (member.firstName) params.set('FirstName', member.firstName);
        if (member.middleName) params.set('MiddleName', member.middleName);
        if (member.lastName) params.set('LastNameAtBirth', member.lastName);
        if (member.birthYear) params.set('BirthDate', String(member.birthYear));
        if (member.birthPlace) params.set('BirthLocation', member.birthPlace);
        if (member.gender) {
          const g = member.gender.toLowerCase();
          if (g === 'm' || g === 'male') params.set('Gender', 'Male');
          else if (g === 'f' || g === 'female') params.set('Gender', 'Female');
        }
        
        createUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=0&${params}`;
      }
      
      console.log('Opening create URL:', createUrl);
      await chrome.tabs.create({ url: createUrl, active: true });
      
      return { 
        success: true, 
        actionType: 'create',
        memberId: member.id,
        name: member.name
      };
    } catch (err) {
      console.error('Error opening create form:', err);
      return {
        success: false,
        actionType: 'create',
        memberId: member.id,
        error: err.message
      };
    }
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