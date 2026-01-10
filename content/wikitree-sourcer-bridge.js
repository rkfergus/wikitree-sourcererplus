// Bridge to communicate with WikiTree Sourcer extension
(function() {
  if (window.getWikiTreeSourcerCitation) return;

  window.getWikiTreeSourcerCitation = function() {
    return new Promise((resolve) => {
      // Method 1: Check if WikiTree Sourcer exposed the citation
      if (window.WikiTreeSourcer?.lastCitation) {
        resolve({ citation: window.WikiTreeSourcer.lastCitation });
        return;
      }

      // Method 2: Send message to WikiTree Sourcer
      const requestId = 'bulk-sourcer-' + Date.now();
      
      const handleResponse = (event) => {
        if (event.detail?.requestId === requestId && event.detail?.citation) {
          window.removeEventListener('wikitree-sourcer-response', handleResponse);
          resolve({ citation: event.detail.citation });
        }
      };
      
      window.addEventListener('wikitree-sourcer-response', handleResponse);
      
      // Send request
      window.dispatchEvent(new CustomEvent('wikitree-sourcer-request', {
        detail: { 
          requestId,
          action: 'getCitation'
        }
      }));
      
      // Timeout after 2 seconds
      setTimeout(() => {
        window.removeEventListener('wikitree-sourcer-response', handleResponse);
        resolve({ error: 'WikiTree Sourcer did not respond' });
      }, 2000);
    });
  };
})();