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

      const primaryLastName = householdMembers[0]?.lastName?.toLowerCase() || '';
      console.log('Looking for profiles matching last name:', primaryLastName);

      let bestMatch = null;
      let bestScore = -1;

      for (const tab of tabs) {
        try {
          // Extract profile ID from URL
          const urlMatch = tab.url.match(/wiki\/([A-Za-z]+-\d+)/);
          if (!urlMatch) continue;
          
          const profileId = urlMatch[1];
          const profileLastName = profileId.split('-')[0]?.toLowerCase() || '';
          
          let score = 0;
          if (profileLastName === primaryLastName) {
            score = 10;
          }
          
          console.log(`Tab profile ${profileId} score: ${score}`);
          
          if (score > bestScore) {
            bestScore = score;
            bestMatch = { 
              currentProfile: profileId,
              tabId: tab.id
            };
          }
        } catch (tabErr) {
          console.log('Error checking tab:', tab.id, tabErr);
        }
      }
      
      // If we found a good match, fetch family data from API
      if (bestMatch && bestScore > 0) {
        console.log('Best matching profile:', bestMatch.currentProfile);
        const familyMembers = await this.fetchFamiliesFromAPI([bestMatch.currentProfile]);
        bestMatch.familyMembers = familyMembers;
      }
      
      return bestMatch;
    } catch (err) {
      console.error('Error detecting WikiTree profiles:', err);
      return null;
    }
  }

  async startBulkSession(data) {
    const { sourceUrl, sourceType, householdMembers, citation, recordTitle, changeNote } = data;
    
    console.log('Starting bulk session with', householdMembers.length, 'members');
    
    const familyData = await this.detectBestWikiTreeProfile(householdMembers);
    console.log('Detected family data:', familyData?.currentProfile, familyData?.familyMembers?.length, 'family members');
    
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
        numericId: null,
        matchStatus: 'unmatched',
        matchConfidence: 0,
        matchSource: null,
        locked: false,
        possibleMatches: []
      })),
      status: 'matching',
      baseProfile: familyData?.currentProfile || null,
      allFamilyMembers: familyData?.familyMembers || []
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
    
    // Update session members
    if (updatedMembers) {
      this.currentSession.members = updatedMembers;
    }
    
    // Gather WikiTree IDs from locked members
    const lockedProfiles = this.currentSession.members
      .filter(m => m.locked && m.wikitreeId)
      .map(m => m.wikitreeId);
    
    console.log('Locked profiles to fetch family for:', lockedProfiles);
    
    // Fetch family data for all locked profiles
    if (lockedProfiles.length > 0) {
      try {
        const familyData = await this.fetchFamiliesFromAPI(lockedProfiles);
        this.currentSession.allFamilyMembers = familyData;
        console.log('Fetched family data:', familyData.length, 'total family members');
      } catch (err) {
        console.error('Error fetching family data:', err);
      }
    }
    
    // Re-run matching for ALL members (locked members keep their wikitreeId but get updated possibleMatches)
    await this.runMatching();
    
    return { session: this.currentSession };
  }

  async fetchFamiliesFromAPI(wikitreeIds) {
    if (wikitreeIds.length === 0) return [];
    
    try {
      const keys = wikitreeIds.join(',');
      console.log('Fetching family data for:', keys);
      
      const data = await this.apiCall(
        `https://api.wikitree.com/api.php?action=getPeople&keys=${encodeURIComponent(keys)}&fields=Name,FirstName,LastNameAtBirth,LastNameCurrent,BirthDate,Parents,Children,Spouses,Siblings,Id`
      );
      
      if (!data || !data[0]?.people) {
        console.log('No people data returned from API');
        return [];
      }
      
      const allFamily = [];
      const seenIds = new Set();
      
      for (const [personKey, person] of Object.entries(data[0].people)) {
        if (!person || person.Name === undefined) continue;
        
        console.log('Processing person:', person.Name);
        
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
        
        // Process family groups
        const familyGroups = [
          { data: person.Parents, relation: 'Parent' },
          { data: person.Spouses, relation: 'Spouse' },
          { data: person.Children, relation: 'Child' },
          { data: person.Siblings, relation: 'Sibling' }
        ];
        
        for (const group of familyGroups) {
          if (!group.data) continue;
          
          // Handle both array and object formats
          const members = Array.isArray(group.data) ? group.data : Object.values(group.data);
          
          for (const fm of members) {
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
            
            console.log('Added family member:', fm.Name, group.relation);
          }
        }
      }
      
      console.log('Total family members extracted:', allFamily.length);
      return allFamily;
    } catch (err) {
      console.error('Error fetching families from API:', err);
      return [];
    }
  }

  async runMatching() {
    const familyMembers = this.currentSession.allFamilyMembers || [];
    console.log('Running matching with', familyMembers.length, 'family members');
    
    for (const member of this.currentSession.members) {
      // Build possible matches for everyone (even locked members, for display)
      const possibleMatches = [];
      
      for (const familyMember of familyMembers) {
        const score = this.calculateFamilyMatchScore(member, familyMember);
        
        if (score > 0.3) {
          possibleMatches.push({
            id: familyMember.wikitreeId,
            numericId: familyMember.numericId,
            displayName: `${familyMember.firstName} ${familyMember.lastName}`.trim(),
            confidence: score,
            source: 'family',
            relation: familyMember.relation,
            birthDate: familyMember.birthDate
          });
        }
      }
      
      // Sort by confidence
      possibleMatches.sort((a, b) => b.confidence - a.confidence);
      member.possibleMatches = possibleMatches;
      
      // Skip changing match status for locked members
      if (member.locked) {
        console.log('Keeping locked member:', member.name, member.wikitreeId);
        continue;
      }
      
      // Set match status based on best match
      if (possibleMatches.length > 0 && possibleMatches[0].confidence > 0.8) {
        member.wikitreeId = possibleMatches[0].id;
        member.numericId = possibleMatches[0].numericId;
        member.matchStatus = 'auto';
        member.matchConfidence = possibleMatches[0].confidence;
        member.matchSource = 'family';
      } else if (possibleMatches.length > 0) {
        member.matchStatus = 'suggested';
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
        'sister': ['sibling']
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

    console.log('Opening', toUpdate.length, 'edit tabs');
    console.log('Opening', toCreate.length, 'new profile forms');

    // Open edit tabs for existing profiles - DO NOT CLOSE THEM
    for (const member of toUpdate) {
      const result = await this.openEditTab(member, changeNote, citation);
      results.push(result);
      
      chrome.runtime.sendMessage({ 
        action: 'citationProgress', 
        memberId: member.id,
        success: result.success,
        error: result.error
      }).catch(() => {});
      
      // Small delay between opening tabs
      await this.delay(500);
    }

    // Open new profile forms
    for (const member of toCreate) {
      const result = await this.openCreateProfileForm(member);
      results.push(result);
      
      chrome.runtime.sendMessage({ 
        action: 'citationProgress', 
        memberId: member.id,
        success: result.success,
        actionType: 'create'
      }).catch(() => {});
      
      await this.delay(500);
    }

    return { results };
  }

  async getNumericId(wikitreeId, existingNumericId = null) {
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

  async openEditTab(member, changeNote, citation) {
    try {
      const numericId = await this.getNumericId(member.wikitreeId, member.numericId);
      
      const editUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=${numericId}`;
      console.log('Opening edit URL:', editUrl);
      
      // Open the tab and keep it open
      const tab = await chrome.tabs.create({ url: editUrl, active: false });
      
      // Wait for page load
      await this.waitForTabLoad(tab.id);
      await this.delay(500);
      
      // Inject the citation into the page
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

          // DO NOT click save - leave for user to review
          return { success: true, staged: true };
        },
        args: [citation, changeNote]
      });
      
      // DO NOT close the tab - leave it open for user review
      
      return { 
        success: result?.result?.success || false, 
        memberId: member.id,
        wikitreeId: member.wikitreeId,
        error: result?.result?.error
      };
    } catch (err) {
      console.error('Failed to open edit tab:', err);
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
      // Find head of household to use as parent reference
      const headMember = this.currentSession?.members?.find(m => 
        m.locked && m.wikitreeId && 
        (m.relationship?.toLowerCase() === 'head' || m.relationship?.toLowerCase() === 'self')
      );
      
      let createUrl;
      
      if (headMember) {
        const parentNumericId = await this.getNumericId(headMember.wikitreeId, headMember.numericId);
        
        const rel = member.relationship?.toLowerCase() || '';
        let who = 'child';
        
        if (rel === 'wife' || rel === 'husband' || rel === 'spouse') {
          who = 'spouse';
        } else if (rel === 'father' || rel === 'mother' || rel === 'parent') {
          who = 'parent';
        } else if (rel === 'brother' || rel === 'sister' || rel === 'sibling') {
          who = 'sibling';
        }
        
        createUrl = `https://www.wikitree.com/index.php?title=Special:EditFamily&u=${parentNumericId}&who=${who}`;
      } else {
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

const controller = new BulkSourcerController();
console.log('WikiTree Bulk Sourcer service worker initialized');