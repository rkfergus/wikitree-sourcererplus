import { WikiTreeAPI } from './api-client.js';
import { ProfileMatcher } from './matcher.js';
import { CitationBuilder } from './citation-builder.js';

class BulkSourcerController {
  constructor() {
    this.currentSession = null;
    this.api = new WikiTreeAPI();
    this.matcher = new ProfileMatcher();
    this.citationBuilder = new CitationBuilder();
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
      
      case 'startBulkSession':
        return this.startBulkSession(message.data);
      
      case 'recalculateMatches':
        return this.recalculateMatches(message.members);
      
      case 'applyAllCitations':
        return this.applyAllCitations(message.members, message.changeNote);
      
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
    const { sourceUrl, householdMembers, recordTitle, changeNote, sourceInfo, site } = data;
    
    const familyData = await this.detectBestWikiTreeProfile(householdMembers);
    
    // Build citations for each member
    const membersWithCitations = householdMembers.map((member, index) => {
      const citation = this.citationBuilder.buildCitation(member, {
        ...sourceInfo,
        recordTitle,
        sourceUrl
      }, site);
      
      return {
        ...member,
        id: member.id || `member-${index}`,
        citation: citation,
        wikitreeId: null,
        numericId: null,
        matchStatus: 'unmatched',
        matchConfidence: 0,
        locked: false,
        possibleMatches: [],
        newProfileParent: null,
        newProfileRelation: null
      };
    });
    
    this.currentSession = {
      id: Date.now(),
      sourceUrl,
      site,
      sourceInfo,
      recordTitle,
      changeNote: changeNote || recordTitle || 'Added source',
      members: membersWithCitations,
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
      const possibleMatches = [];
      
      for (const familyMember of familyMembers) {
        const score = this.matcher.calculateScore(member, familyMember);
        if (score > 0.3) {
          possibleMatches.push({
            id: familyMember.wikitreeId,
            numericId: familyMember.numericId,
            firstName: familyMember.firstName,
            lastName: familyMember.lastName,
            displayName: `${familyMember.firstName} ${familyMember.lastName}`.trim(),
            confidence: score,
            relation: familyMember.relation,
            birthYear: familyMember.birthYear,
            deathYear: familyMember.deathYear
          });
        }
      }
      
      possibleMatches.sort((a, b) => b.confidence - a.confidence);
      member.possibleMatches = possibleMatches;
      
      if (member.locked) continue;
      
      if (possibleMatches.length > 0 && possibleMatches[0].confidence > 0.7) {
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

  async applyAllCitations(members, changeNote) {
    const results = [];
    
    const toUpdate = members.filter(m => m.locked && m.wikitreeId && m.matchStatus !== 'new');
    const toCreate = members.filter(m => m.locked && m.matchStatus === 'new');

    for (const member of toUpdate) {
      const result = await this.openEditTab(member, changeNote);
      results.push(result);
      
      chrome.runtime.sendMessage({ 
        action: 'citationProgress', 
        memberId: member.id,
        success: result.success,
        error: result.error
      }).catch(() => {});
      
      await new Promise(r => setTimeout(r, 500));
    }

    for (const member of toCreate) {
      const result = await this.openCreateProfileForm(member, changeNote);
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

  async openEditTab(member, changeNote) {
    try {
      const numericId = await this.api.getNumericId(member.wikitreeId, member.numericId);
      const editUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=${numericId}`;
      
      const tab = await chrome.tabs.create({ url: editUrl, active: false });
      
      await this.waitForTabLoad(tab.id);
      await new Promise(r => setTimeout(r, 500));
      
      const citation = member.citation || `* Source citation for ${member.name}`;
      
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

  async openCreateProfileForm(member, changeNote) {
    try {
      let createUrl;
      
      if (member.newProfileParent) {
        const parentNumericId = await this.api.getNumericId(member.newProfileParent);
        const rel = member.newProfileRelation || 'child';
        createUrl = `https://www.wikitree.com/index.php?title=Special:EditFamily&u=${parentNumericId}&who=${rel}`;
      } else {
        createUrl = `https://www.wikitree.com/index.php?title=Special:EditPerson&u=0`;
      }
      
      const tab = await chrome.tabs.create({ url: createUrl, active: true });
      
      await this.waitForTabLoad(tab.id);
      await new Promise(r => setTimeout(r, 1500));
      
      const citation = member.citation || `* Source citation for ${member.name}`;
      
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (memberData, citationText) => {
          // Helper to set field value
          const setField = (selectors, value) => {
            if (!value) return;
            for (const selector of selectors) {
              const el = document.querySelector(selector);
              if (el) {
                el.value = value;
                el.dispatchEvent(new Event('change', { bubbles: true }));
                el.dispatchEvent(new Event('input', { bubbles: true }));
                return true;
              }
            }
            return false;
          };
          
          // Basic data fields - try multiple selector patterns
          setField([
            'input[name="mFirstName"]', 
            'input[name="FirstName"]',
            '#mFirstName',
            '#FirstName'
          ], memberData.firstName);
          
          setField([
            'input[name="mMiddleName"]',
            'input[name="MiddleName"]',
            '#mMiddleName'
          ], memberData.middleName);
          
          setField([
            'input[name="mLastNameAtBirth"]',
            'input[name="LastNameAtBirth"]',
            '#mLastNameAtBirth'
          ], memberData.lastName);
          
          // Birth info
          if (memberData.birthYear) {
            setField([
              'input[name="mBirthDate"]',
              'input[name="BirthDate"]',
              '#mBirthDate'
            ], memberData.birthYear.toString());
          }
          
          setField([
            'input[name="mBirthLocation"]',
            'input[name="BirthLocation"]',
            '#mBirthLocation'
          ], memberData.birthPlace);
          
          // Gender
          if (memberData.gender) {
            const g = memberData.gender.toLowerCase();
            let genderValue = '';
            if (g === 'm' || g === 'male') genderValue = 'Male';
            else if (g === 'f' || g === 'female') genderValue = 'Female';
            
            if (genderValue) {
              const genderSelect = document.querySelector('select[name="mGender"], select[name="Gender"], #mGender');
              if (genderSelect) {
                genderSelect.value = genderValue;
                genderSelect.dispatchEvent(new Event('change', { bubbles: true }));
              }
            }
          }
          
          // Add citation to biography/sources
          const bioTextarea = document.querySelector('textarea[name="wpTextbox1"]');
          if (bioTextarea) {
            let bioText = bioTextarea.value || '';
            
            // Add sources section if not present
            if (!bioText.match(/== ?Sources? ?==/i)) {
              bioText = bioText.trim() + '\n\n== Sources ==\n';
            }
            
            // Insert citation after sources header
            const sourcesMatch = bioText.match(/== ?Sources? ?==/i);
            if (sourcesMatch) {
              const insertPos = sourcesMatch.index + sourcesMatch[0].length;
              bioText = bioText.slice(0, insertPos) + '\n' + citationText + bioText.slice(insertPos);
            }
            
            bioTextarea.value = bioText;
            bioTextarea.dispatchEvent(new Event('change', { bubbles: true }));
          }
          
          return { success: true };
        },
        args: [member, citation]
      });
      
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