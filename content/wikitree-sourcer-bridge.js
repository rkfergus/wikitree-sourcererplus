// Bridge to communicate with WikiTree Sourcer extension
(function() {
  if (window.getWikiTreeSourcerCitations) return;

  // Get all citations from WikiTree Sourcer (one per person)
  window.getWikiTreeSourcerCitations = async function() {
    return new Promise((resolve) => {
      // Method 1: Check if WikiTree Sourcer has stored citations in the page
      // WikiTree Sourcer typically stores data in window or sessionStorage
      
      // Try to find WikiTree Sourcer's data
      const sourcerData = window.WikiTreeSourcer || 
                          window.wikitreeSourcerData ||
                          sessionStorage.getItem('wikitree-sourcer-citations');
      
      if (sourcerData) {
        try {
          const data = typeof sourcerData === 'string' ? JSON.parse(sourcerData) : sourcerData;
          if (data.citations) {
            resolve({ citations: data.citations });
            return;
          }
        } catch (e) {
          console.log('Could not parse WikiTree Sourcer data:', e);
        }
      }

      // Method 2: Send custom event request to WikiTree Sourcer
      const requestId = 'bulk-sourcer-' + Date.now();
      
      const handleResponse = (event) => {
        if (event.detail?.requestId === requestId) {
          window.removeEventListener('wikitree-sourcer-response', handleResponse);
          resolve({ citations: event.detail.citations || {} });
        }
      };
      
      window.addEventListener('wikitree-sourcer-response', handleResponse);
      
      window.dispatchEvent(new CustomEvent('wikitree-sourcer-request', {
        detail: { 
          requestId,
          action: 'getAllCitations'
        }
      }));
      
      // Method 3: Try to click WikiTree Sourcer's button programmatically 
      // and capture the output
      setTimeout(() => {
        window.removeEventListener('wikitree-sourcer-response', handleResponse);
        
        // Try to find citations in the clipboard or page
        const citationElements = document.querySelectorAll('[data-wikitree-citation], .wikitree-sourcer-citation');
        if (citationElements.length > 0) {
          const citations = {};
          citationElements.forEach((el, idx) => {
            const personName = el.dataset.personName || `person-${idx}`;
            citations[personName] = el.textContent || el.value;
          });
          resolve({ citations });
          return;
        }
        
        resolve({ error: 'WikiTree Sourcer citations not found. Please click WikiTree Sourcer first to build citations.' });
      }, 1000);
    });
  };

  // Get citation for a specific person by index or name
  window.getWikiTreeSourcerCitationForPerson = function(personIndex, personName) {
    // This will be called after extracting household to map citations to people
    return new Promise((resolve) => {
      window.getWikiTreeSourcerCitations().then(result => {
        if (result.error) {
          resolve({ error: result.error });
          return;
        }
        
        const citations = result.citations || {};
        
        // Try to find by name first
        if (personName && citations[personName]) {
          resolve({ citation: citations[personName] });
          return;
        }
        
        // Try by index
        const citationArray = Object.values(citations);
        if (personIndex < citationArray.length) {
          resolve({ citation: citationArray[personIndex] });
          return;
        }
        
        resolve({ error: 'Citation not found for this person' });
      });
    });
  };
})();