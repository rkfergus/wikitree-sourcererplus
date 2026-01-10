import { WikiTreeAPI } from './api-client.js';
import { ProfileMatcher } from './matcher.js';

class BulkSourcerController {
  constructor() {
    this.currentSession = null;
    this.api = new WikiTreeAPI();
    this.matcher = new ProfileMatcher();
    this.setupMessageHandlers();
  }

  setupMessageHandlers() {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      console.log('Received:', message.action);
      this.handleMessage(message, sender).then(sendResponse).catch(err => {
        console.error('Handler error:', err);
        sendResponse({ error: err.message });
      });
      return true;
    });
  }

  async handleMessage(message, sender) {
    switch (message.action) {
      case 'extractHousehold':
        return this.extractHousehold();
        
      case 'getCitationFromSourcer':
        return this.getCitationFromSourcer();
      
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
        return { error: `Unknown action: ${message.action}` };
    }
  }

  async extractHousehold() {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab) throw new Error('No active tab');
    
    await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      files: ['content/extractor.js']
    });
    
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      func: () => window.bulkSourcerExtract?.()
    });
    
    return result?.result;
  }

  async getCitationFromSourcer() {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab) throw new Error('No active tab');
    
    // Inject bridge script
    await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      files: ['content/wikit ree-sourcer-bridge.js']
    });
    
    // Try to get citation from WikiTree Sourcer
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      func: () => window.getWikiTreeSourcerCitation?.()
    });
    
    return result?.result;
  }

  async detectBestWikiTreeProfile(householdMembers) {
    const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabs = await chrome.tabs.query({ 
      url: 'https://www.wikitree.com/wiki/*',
      windowId: currentTab?.windowId
    });
    
    if (tabs.length === 0) return null;

    const primaryLastName = householdMembers[0]?.lastName?.toLowerCase() || '';
    let bestMatch = null;
    let bestScore = -1;

    for (const tab of tabs) {
      const urlMatch = tab.url.match(/wiki\/([A-Za-z]+-\d+)/);
      if (!urlMatch) continue;
      
      const profileId = urlMatch[1];
      const profileLastName = profileId.split('-')[0]?.toLowerCase() || '';
      
      const score = profileLastName === primaryLastName ? 10 : 0;
      
      if (score > bestScore) {
        bestScore = score;
        bestMatch = { currentProfile: profileId };
      }
    }
    
    if (bestMatch && bestScore > 0) {
      const familyMembers = await this.api.fetchFamiliesWithNuclear([bestMatch.currentProfile]);
      bestMatch.familyMembers = familyMembers;
    }
    
    return bestMatch;
  }

  async startBulkSession(data) {
    const { sourceUrl, householdMembers, citation, recordTitle, changeNote } = data;
    
    const familyData = await this.detectBestWikiTreeProfile(householdMembers);
    
    this.currentSession = {
      id: Date.now(),
      sourceUrl,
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
        locked: false,
        possibleMatches: [],
        newProfileParent: null
      })),
      baseProfile: familyData?.currentProfile || null,
      allFamilyMembers: familyData?.familyMembers || []
    };

    await this.runMatching();
    return { session: this.currentSession };
  }

  async recalculateMatches(updatedMembers) {
    if (!this.currentSession) throw new Error('No session');
    
    if (updatedMembers) {
      this.currentSession.members = updatedMembers;
    }
    
    const lockedProfiles = this.currentSession.members
      .filter(m => m.locked && m.wikitreeId)
      .map(m => m.wikitreeId);
    
    console.log('Fetching family for locked profiles:', lockedProfiles);
    
    if (lockedProfiles.length > 0) {
      const familyData = await this.api.fetchFamiliesWithNuclear(lockedProfiles);
      this.currentSession.allFamilyMembers = familyData;
      console.log('Got', familyData.length, 'family members');
    }
    
    await this.runMatching();
    return { session: this.currentSession };
  }

  async runMatching() {
    const familyMembers = this.currentSession.allFamilyMembers || [];
    
    for (const member of this.currentSession.members) {
      // Always rebuild possible matches
      const possibleMatches = [];
      
      for (const familyMember of familyMembers) {
        const score = this.matcher.calculateScore(member, familyMember);
        if (score > 0.3) {
          possibleMatches.push({
            id: familyMember.wikitreeId,
            numericId: familyMember.numericId,
            displayName: `${familyMember.firstName} ${familyMember.lastName}`.trim(),
            confidence: score,
            relation: familyMember.relation,
            birthDate: familyMember.birthDate
          });
        }
      }
      
      possibleMatches.sort((a, b) => b.confidence - a.confidence);
      member.possibleMatches = possibleMatches;
      
      // Skip status update for locked members
      if (member.locked) continue;
      
      // Update status based on matches
      if (possibleMatches.length > 0 && possibleMatches[0].confidence > 0.8) {
        member.wikitreeId = possibleMatches[0].id;
        member.numericId = possibleMatches[0].numericId;
        member.matchStatus = 'auto';
        member.matchConfidence = possibleMatches[0].confidence;
      } else {
        member.matchStatus = 'unmatched';
        member.wikitreeId = null;
        member.numericId = null;
      }
    }
  }

  async applyAllCitations(members, changeNote, citation) {
    const results = [];
    
    const toUpdate = members.filter(m => m.locked && m.wikitreeId && m.matchStatus !== 'new');
    const toCreate = members.filter(m => m.locked && m.matchStatus === 'new');

    // Open edit tabs
    for (const member of toUpdate) {
      const result = await this.openEditTab(member, changeNote, citation);
      results.push(result);
      
      chrome.runtime.sendMessage({ 
        action: 'citationProgress', 
        memberId: member.id,
        success: result.success,
        error: result.error
      }).catch(() => {});
      
      await new Promise(r => setTimeout(r, 500));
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
      
      await new Promise(r => setTimeout(r, 500));
    }

    return { results };
  }

  async openEditTab(member, changeNote, citation) {
    try {
      const numericId = await this.api.getNumericId(member.wikitreeId, member.numericId);
      const editUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=${numericId}`;
      
      const tab = await chrome.tabs.create({ url: editUrl, active: false });
      
      await this.waitForTabLoad(tab.id);
      await new Promise(r => setTimeout(r, 500));
      
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (citationText, changeNoteText) => {
          const bioTextarea = document.querySelector('textarea[name="wpTextbox1"]');
          if (!bioTextarea) return { success: false, error: 'Biography textarea not found' };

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

          const changeNoteInput = document.querySelector('input[name="wpSummary"]');
          if (changeNoteInput) changeNoteInput.value = changeNoteText;

          return { success: true };
        },
        args: [citation, changeNote]
      });
      
      return { 
        success: result?.result?.success || false, 
        memberId: member.id,
        wikitreeId: member.wikitreeId
      };
    } catch (err) {
      return { 
        success: false, 
        memberId: member.id, 
        error: err.message 
      };
    }
  }

  async openCreateProfileForm(member) {
    try {
      let createUrl;
      
      if (member.newProfileParent) {
        const parentNumericId = await this.api.getNumericId(member.newProfileParent);
        const rel = member.newProfileRelation || 'child';
        createUrl = `https://www.wikitree.com/index.php?title=Special:EditFamily&u=${parentNumericId}&who=${rel}`;
      } else {
        // Fallback to standalone creation
        const params = new URLSearchParams();
        if (member.firstName) params.set('FirstName', member.firstName);
        if (member.lastName) params.set('LastNameAtBirth', member.lastName);
        if (member.birthYear) params.set('BirthDate', String(member.birthYear));
        createUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=0&${params}`;
      }
      
      await chrome.tabs.create({ url: createUrl, active: true });
      
      return { 
        success: true, 
        actionType: 'create',
        memberId: member.id
      };
    } catch (err) {
      return {
        success: false,
        actionType: 'create',
        memberId: member.id,
        error: err.message
      };
    }
  }

  async waitForTabLoad(tabId) {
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
}

const controller = new BulkSourcerController();