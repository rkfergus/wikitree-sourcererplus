class SourcerBridge {
  constructor() {
    this.sourcerId = null;
    this.isAvailable = false;
    this.checkAvailability();
  }

  async checkAvailability() {


    async function findSourcerExtension() {
        // Get all extensions (requires management permission)
        // Add "management" to permissions in manifest.json temporarily
        
        const extensions = await chrome.management.getAll();
        const sourcer = extensions.find(ext => 
            ext.name.includes('WikiTree Sourcer')
        );
        
        if (sourcer) {
            console.log('Found WikiTree Sourcer:', sourcer.id, sourcer.name);
            return sourcer.id;
        }
        
        return null;
    }

    // List of known WikiTree Sourcer extension IDs
    // (you'll need to add the actual ID once you find it)
    const knownIds = findSourcerExtension();

    // Or try to detect it dynamically
    try {
      // Try sending a ping message to see if it responds
      for (const id of knownIds) {
        try {
          const response = await chrome.runtime.sendMessage(id, { action: 'ping' });
          if (response) {
            this.sourcerId = id;
            this.isAvailable = true;
            console.log('WikiTree Sourcer found at:', id);
            break;
          }
        } catch (e) {
          // Extension not found or doesn't respond
        }
      }
    } catch (error) {
      console.log('WikiTree Sourcer not available');
    }
  }

  async requestCitation(url, data) {
    if (!this.isAvailable) {
      return null;
    }

    try {
      const response = await chrome.runtime.sendMessage(this.sourcerId, {
        action: 'buildCitation',
        url: url,
        data: data
      });
      
      return response?.citation;
    } catch (error) {
      console.error('Failed to get citation from Sourcer:', error);
      return null;
    }
  }

  // Alternative: Trigger Sourcer in the page and grab result
  async triggerAndExtract(tabId) {
    return await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        return new Promise((resolve) => {
          // Find and click WikiTree Sourcer button
          const buttons = document.querySelectorAll('button');
          let sourcerButton = null;
          
          for (const btn of buttons) {
            if (btn.textContent.includes('Sourcer') || 
                btn.getAttribute('aria-label')?.includes('WikiTree')) {
              sourcerButton = btn;
              break;
            }
          }
          
          if (sourcerButton) {
            sourcerButton.click();
            
            // Wait for citation to appear
            setTimeout(() => {
              // Look for the citation in various possible locations
              const citationElement = document.querySelector(
                '.wikitree-citation, [class*="citation"], #citation-output'
              );
              
              resolve({
                success: true,
                citation: citationElement?.textContent || null
              });
            }, 2000);
          } else {
            resolve({ success: false, error: 'Sourcer button not found' });
          }
        });
      }
    });
  }
}