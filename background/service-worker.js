// Fixed service worker with proper error handling
class BulkSourcerController {
  constructor() {
    this.currentSession = null;
    this.setupMessageHandlers();
  }

  setupMessageHandlers() {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      // Handle async properly
      this.handleMessage(message, sender)
        .then(sendResponse)
        .catch(error => {
          console.error('Message handler error:', error);
          sendResponse({ error: error.message });
        });
      return true; // Keep channel open for async response
    });
  }

  async handleMessage(message, sender) {
    console.log('Received message:', message.action, sender);
    
    switch (message.action) {
      case 'extractHousehold':
        // Get the active tab since popup doesn't have sender.tab
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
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
      
      case 'buildCitationWithSourcer':
        return this.trySourcerIntegration();
      
      default:
        console.warn('Unknown action:', message.action);
        return { error: 'Unknown action: ' + message.action };
    }
  }

  async extractHousehold(tabId) {
    try {
      // First, check if WikiTree Sourcer has already built a citation
      const sourcerCheck = await this.checkForSourcerCitation(tabId);
      
      // Then extract household data
      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          // This function runs in the page context
          if (typeof window.bulkSourcerExtract === 'function') {
            return window.bulkSourcerExtract();
          }
          return null;
        }
      });
      
      const extractedData = result?.result;
      
      if (extractedData && sourcerCheck.citation) {
        extractedData.citation = sourcerCheck.citation;
      }
      
      return extractedData;
    } catch (error) {
      console.error('Extraction error:', error);
      throw new Error('Failed to extract household data: ' + error.message);
    }
  }

  async checkForSourcerCitation(tabId) {
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          // Try to find WikiTree Sourcer's citation if it exists on the page
          // They might store it in different ways
          
          // Method 1: Check if they put it in a known element
          const sourcerElements = document.querySelectorAll(
            '[class*="sourcer"], [id*="sourcer"], [data-sourcer]'
          );
          
          for (const el of sourcerElements) {
            const text = el.textContent.trim();
            if (text.includes('{{') || text.includes('[[')) {
              return { citation: text };
            }
          }
          
          // Method 2: Check sessionStorage/localStorage
          const stored = sessionStorage.getItem('wikitree-sourcer-citation') ||
                        localStorage.getItem('wikitree-sourcer-citation');
          if (stored) {
            return { citation: stored };
          }
          
          // Method 3: Check for global variable
          if (window.WikiTreeSourcer?.lastCitation) {
            return { citation: window.WikiTreeSourcer.lastCitation };
          }
          
          return { citation: null };
        }
      });
      
      return result?.result || { citation: null };
    } catch (error) {
      console.log('No Sourcer citation found:', error);
      return { citation: null };
    }
  }

  async trySourcerIntegration() {
    // Try different methods to integrate with WikiTree Sourcer
    
    // Method 1: Try direct extension messaging
    // First we need to find WikiTree Sourcer's extension ID
    const sourcerIds = [
      // These are potential IDs - you'd need to find the actual one
      // You can find it by looking at chrome://extensions when Sourcer is installed
      'lamhfmadlmgecjpfmghnjlcaceiokfap', // Example - replace with actual
    ];
    
    for (const extensionId of sourcerIds) {
      try {
        const response = await chrome.runtime.sendMessage(
          extensionId,
          { 
            action: 'buildCitation',
            // Include any data WikiTree Sourcer might need
            url: this.currentSession?.sourceUrl
          }
        );
        
        if (response && response.citation) {
          console.log('Got citation from WikiTree Sourcer:', response);
          return response;
        }
      } catch (error) {
        console.log(`Extension ${extensionId} not available:`, error);
      }
    }
    
    // Method 2: Try to trigger WikiTree Sourcer programmatically
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: activeTab.id },
        func: () => {
          // Try to click WikiTree Sourcer's button if it exists
          const sourcerButton = document.querySelector(
            '[aria-label*="WikiTree"], [title*="WikiTree"], button[class*="sourcer"]'
          );
          
          if (sourcerButton) {
            sourcerButton.click();
            
            // Wait a bit for it to generate
            return new Promise(resolve => {
              setTimeout(() => {
                // Try to grab the result
                const citation = document.querySelector('[class*="citation"]')?.textContent;
                resolve({ triggered: true, citation });
              }, 1000);
            });
          }
          
          return { triggered: false };
        }
      });
      
      return result?.result;
    } catch (error) {
      console.error('Could not trigger Sourcer:', error);
    }
    
    return { available: false };
  }

  async startBulkSession(data) {
    const { sourceUrl, sourceType, householdMembers, citation, censusYear } = data;
    
    this.currentSession = {
      id: Date.now(),
      sourceUrl,
      sourceType,
      citation: citation || this.buildFallbackCitation(sourceUrl, sourceType, censusYear),
      members: householdMembers.map(member => ({
        ...member,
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
      member.matchStatus = 'manual'; // Default to manual for now
      // Real matching logic would go here
    }
    
    this.currentSession.status = 'ready';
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
    // Simplified for testing
    this.currentSession.status = 'applying';
    const results = [];

    for (const member of this.currentSession.members) {
      if (member.wikitreeId) {
        // Simulate application
        results.push({ success: true, memberId: member.id });
        member.citationApplied = true;
      }
    }

    this.currentSession.status = 'complete';
    return { results, session: this.currentSession };
  }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Initialize
const controller = new BulkSourcerController();