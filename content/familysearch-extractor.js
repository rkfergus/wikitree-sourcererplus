// FamilySearch household extraction
window.bulkSourcerExtract = function() {
  const data = {
    sourceType: 'unknown',
    sourceUrl: window.location.href,
    householdMembers: [],
    rawData: {}
  };

  // Detect record type
  if (window.location.href.includes('census')) {
    data.sourceType = 'census';
  }

  // Try to extract from the structured data on the page
  // FamilySearch often has JSON-LD or specific data attributes
  
  // Method 1: Look for household table
  const householdTable = document.querySelector('[data-testid="household-table"]') 
    || document.querySelector('.household-table')
    || document.querySelector('table');

  if (householdTable) {
    const rows = householdTable.querySelectorAll('tbody tr');
    rows.forEach((row, index) => {
      const cells = row.querySelectorAll('td');
      if (cells.length >= 2) {
        const member = {
          id: `fs-${index}`,
          name: cells[0]?.textContent?.trim() || '',
          relationship: cells[1]?.textContent?.trim() || '',
          age: cells[2]?.textContent?.trim() || '',
          birthYear: null,
          gender: null
        };
        
        // Parse name into first/last
        const nameParts = member.name.split(' ');
        member.firstName = nameParts[0];
        member.lastName = nameParts[nameParts.length - 1];
        
        // Calculate birth year from age and census year
        if (member.age && data.censusYear) {
          member.birthYear = data.censusYear - parseInt(member.age);
        }
        
        data.householdMembers.push(member);
      }
    });
  }

  // Method 2: Look for detail panels (single person view)
  const detailPanels = document.querySelectorAll('[data-testid="conclusion-panel"]');
  detailPanels.forEach(panel => {
    const nameEl = panel.querySelector('[data-testid="name"]');
    const birthEl = panel.querySelector('[data-testid="birth"]');
    
    if (nameEl) {
      data.householdMembers.push({
        name: nameEl.textContent.trim(),
        birthYear: birthEl?.textContent?.match(/\d{4}/)?.[0]
      });
    }
  });

  // Extract census year from page
  const yearMatch = document.body.textContent.match(/(\d{4})\s*(Census|United States Census)/i);
  if (yearMatch) {
    data.censusYear = parseInt(yearMatch[1]);
  }

  // Try to grab any citation WikiTree Sourcer might have built
  // (if it exposes it)
  if (window.WikiTreeSourcerData) {
    data.citation = window.WikiTreeSourcerData.citation;
  }

  return data;
};

// Auto-run and notify extension
(function() {
  // Listen for extraction requests
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'extract') {
      sendResponse(window.bulkSourcerExtract());
    }
  });
})();