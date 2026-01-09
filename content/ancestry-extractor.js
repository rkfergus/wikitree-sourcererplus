// Ancestry.com household extraction
window.bulkSourcerExtract = function() {
  const data = {
    sourceType: 'unknown',
    sourceUrl: window.location.href,
    householdMembers: [],
    rawData: {}
  };

  // Detect record type from URL or page content
  const url = window.location.href.toLowerCase();
  if (url.includes('census')) {
    data.sourceType = 'census';
  } else if (url.includes('birth')) {
    data.sourceType = 'birth';
  } else if (url.includes('death')) {
    data.sourceType = 'death';
  } else if (url.includes('marriage')) {
    data.sourceType = 'marriage';
  }

  // Ancestry household member extraction
  // Look for household section
  const householdSection = document.querySelector('#householdTable') 
    || document.querySelector('[data-testid="household"]')
    || document.querySelector('.household');

  if (householdSection) {
    const memberRows = householdSection.querySelectorAll('tr[data-record-id], .householdMember');
    
    memberRows.forEach((row, index) => {
      const member = {
        id: row.dataset?.recordId || `anc-${index}`,
        name: '',
        firstName: '',
        lastName: '',
        age: '',
        birthYear: null,
        relationship: '',
        gender: ''
      };

      // Try various selectors Ancestry uses
      const nameEl = row.querySelector('.name, [data-testid="name"], a');
      const ageEl = row.querySelector('.age, [data-testid="age"]');
      const relEl = row.querySelector('.relationship, [data-testid="relationship"]');
      const genderEl = row.querySelector('.gender, [data-testid="gender"]');

      if (nameEl) {
        member.name = nameEl.textContent.trim();
        const nameParts = member.name.split(/\s+/);
        member.firstName = nameParts[0];
        member.lastName = nameParts[nameParts.length - 1];
      }

      if (ageEl) {
        member.age = ageEl.textContent.trim();
      }

      if (relEl) {
        member.relationship = relEl.textContent.trim();
      }

      if (genderEl) {
        member.gender = genderEl.textContent.trim();
      }

      if (member.name) {
        data.householdMembers.push(member);
      }
    });
  }

  // Extract from the record detail view if no household
  if (data.householdMembers.length === 0) {
    const recordData = extractRecordDetails();
    if (recordData) {
      data.householdMembers.push(recordData);
      Object.assign(data.rawData, recordData.rawFields || {});
    }
  }

  // Try to get census year
  const pageText = document.body.textContent;
  const yearMatch = pageText.match(/(\d{4})\s*(United States|U\.?S\.?|Federal)?\s*Census/i);
  if (yearMatch) {
    data.censusYear = parseInt(yearMatch[1]);
    
    // Calculate birth years from ages
    data.householdMembers.forEach(member => {
      if (member.age && !member.birthYear) {
        const ageNum = parseInt(member.age);
        if (!isNaN(ageNum)) {
          member.birthYear = data.censusYear - ageNum;
        }
      }
    });
  }

  return data;
};

function extractRecordDetails() {
  const details = {
    id: 'anc-single',
    rawFields: {}
  };

  // Look for the record detail table/list
  const detailRows = document.querySelectorAll('.recordFieldAndValue, [data-testid="record-field"]');
  
  detailRows.forEach(row => {
    const label = row.querySelector('.recordFieldLabel, label')?.textContent?.trim()?.toLowerCase();
    const value = row.querySelector('.recordFieldValue, .value')?.textContent?.trim();
    
    if (label && value) {
      details.rawFields[label] = value;
      
      // Map common fields
      if (label.includes('name')) {
        details.name = value;
        const parts = value.split(/\s+/);
        details.firstName = parts[0];
        details.lastName = parts[parts.length - 1];
      } else if (label.includes('age')) {
        details.age = value;
      } else if (label.includes('birth') && label.includes('year')) {
        details.birthYear = parseInt(value);
      } else if (label.includes('birth') && label.includes('place')) {
        details.birthPlace = value;
      } else if (label.includes('gender') || label.includes('sex')) {
        details.gender = value;
      }
    }
  });

  return details.name ? details : null;
}

// Message listener
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'extract') {
    sendResponse(window.bulkSourcerExtract());
  }
});