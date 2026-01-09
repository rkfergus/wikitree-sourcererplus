// Unified extractor for FamilySearch and Ancestry
(function() {
  // Avoid re-defining if already loaded
  if (window.bulkSourcerExtract) return;

  window.bulkSourcerExtract = function() {
    const url = window.location.href;
    
    if (url.includes('familysearch.org')) {
      return extractFamilySearch();
    } else if (url.includes('ancestry.com') || url.includes('ancestry.co.uk')) {
      return extractAncestry();
    }
    
    return { error: 'Unsupported site', householdMembers: [] };
  };

  function extractFamilySearch() {
    const data = {
      site: 'familysearch',
      sourceType: detectRecordType(window.location.href),
      sourceUrl: window.location.href,
      householdMembers: [],
      censusYear: null
    };

    // Extract census year from URL or page
    const yearMatch = document.body.textContent.match(/(\d{4})\s*(Census|United States Census)/i);
    if (yearMatch) {
      data.censusYear = parseInt(yearMatch[1]);
    }

    // FamilySearch has different layouts - try multiple approaches
    
    // Approach 1: Look for the person/household data in the page's data layer
    const scriptTags = document.querySelectorAll('script[type="application/ld+json"]');
    scriptTags.forEach(script => {
      try {
        const jsonData = JSON.parse(script.textContent);
        if (jsonData.name) {
          // Found structured person data
          data.householdMembers.push(parseStructuredPerson(jsonData));
        }
      } catch (e) {}
    });

    // Approach 2: Parse the visible household table
    const tables = document.querySelectorAll('table');
    tables.forEach(table => {
      const headers = Array.from(table.querySelectorAll('th')).map(th => th.textContent.trim().toLowerCase());
      
      // Check if this looks like a household table
      if (headers.some(h => h.includes('name') || h.includes('relationship'))) {
        const rows = table.querySelectorAll('tbody tr');
        rows.forEach((row, index) => {
          const member = parseTableRow(row, headers, index, data.censusYear);
          if (member && member.name) {
            // Avoid duplicates
            if (!data.householdMembers.some(m => m.name === member.name)) {
              data.householdMembers.push(member);
            }
          }
        });
      }
    });

    // Approach 3: Look for detail sections with labeled fields
    if (data.householdMembers.length === 0) {
      const detailPerson = extractDetailView();
      if (detailPerson) {
        data.householdMembers.push(detailPerson);
      }
    }

    return data;
  }

  function extractAncestry() {
    const data = {
      site: 'ancestry',
      sourceType: detectRecordType(window.location.href),
      sourceUrl: window.location.href,
      householdMembers: [],
      censusYear: null
    };

    // Extract census year
    const pageText = document.body.textContent;
    const yearMatch = pageText.match(/(\d{4})\s*(United States|U\.?S\.?|Federal)?\s*Census/i);
    if (yearMatch) {
      data.censusYear = parseInt(yearMatch[1]);
    }

    // Look for household table - Ancestry uses various class names
    const householdSelectors = [
      '#recordData table',
      '.household table',
      '[data-testid="household-table"]',
      '.record-table'
    ];

    let householdTable = null;
    for (const selector of householdSelectors) {
      householdTable = document.querySelector(selector);
      if (householdTable) break;
    }

    if (householdTable) {
      const rows = householdTable.querySelectorAll('tr');
      let headers = [];
      
      rows.forEach((row, index) => {
        const cells = row.querySelectorAll('th, td');
        
        // First row with th elements is headers
        if (row.querySelectorAll('th').length > 0) {
          headers = Array.from(cells).map(c => c.textContent.trim().toLowerCase());
          return;
        }
        
        if (cells.length > 0) {
          const member = parseTableRow(row, headers, index, data.censusYear);
          if (member && member.name) {
            data.householdMembers.push(member);
          }
        }
      });
    }

    // If no household table, extract single record
    if (data.householdMembers.length === 0) {
      const singlePerson = extractAncestryDetailView();
      if (singlePerson) {
        data.householdMembers.push(singlePerson);
      }
    }

    return data;
  }

  function detectRecordType(url) {
    const lowerUrl = url.toLowerCase();
    if (lowerUrl.includes('census')) return 'census';
    if (lowerUrl.includes('birth')) return 'birth';
    if (lowerUrl.includes('death')) return 'death';
    if (lowerUrl.includes('marriage')) return 'marriage';
    if (lowerUrl.includes('baptism')) return 'baptism';
    return 'unknown';
  }

  function parseTableRow(row, headers, index, censusYear) {
    const cells = Array.from(row.querySelectorAll('td'));
    const member = {
      id: `extracted-${index}`,
      name: '',
      firstName: '',
      lastName: '',
      age: '',
      birthYear: null,
      relationship: '',
      gender: ''
    };

    cells.forEach((cell, cellIndex) => {
      const header = headers[cellIndex] || '';
      const value = cell.textContent.trim();
      
      if (header.includes('name') || cellIndex === 0) {
        // Check if the cell contains a link (name is usually linked)
        const link = cell.querySelector('a');
        member.name = link ? link.textContent.trim() : value;
        parseName(member);
      } else if (header.includes('age')) {
        member.age = value;
        if (censusYear && value) {
          const ageNum = parseInt(value);
          if (!isNaN(ageNum)) {
            member.birthYear = censusYear - ageNum;
          }
        }
      } else if (header.includes('relation')) {
        member.relationship = value;
      } else if (header.includes('sex') || header.includes('gender')) {
        member.gender = value;
      } else if (header.includes('birth') && header.includes('year')) {
        member.birthYear = parseInt(value) || null;
      } else if (header.includes('birth') && header.includes('place')) {
        member.birthPlace = value;
      }
    });

    return member;
  }

  function parseName(member) {
    if (!member.name) return;
    
    const parts = member.name.split(/\s+/);
    if (parts.length >= 1) {
      member.firstName = parts[0];
    }
    if (parts.length >= 2) {
      member.lastName = parts[parts.length - 1];
    }
    // Handle middle names
    if (parts.length > 2) {
      member.middleName = parts.slice(1, -1).join(' ');
    }
  }

  function parseStructuredPerson(data) {
    return {
      id: 'structured-0',
      name: data.name || '',
      firstName: data.givenName || '',
      lastName: data.familyName || '',
      birthYear: data.birthDate ? parseInt(data.birthDate.split('-')[0]) : null,
      birthPlace: data.birthPlace?.name || ''
    };
  }

  function extractDetailView() {
    const person = {
      id: 'detail-0',
      name: '',
      firstName: '',
      lastName: ''
    };

    // Look for labeled field pairs
    const fieldContainers = document.querySelectorAll('[data-testid], .field, .detail-field');
    fieldContainers.forEach(container => {
      const label = container.querySelector('label, .label, dt')?.textContent?.toLowerCase() || '';
      const value = container.querySelector('.value, dd, span:last-child')?.textContent?.trim() || '';
      
      if (label.includes('name') && !person.name) {
        person.name = value;
        parseName(person);
      } else if (label.includes('birth') && label.includes('date')) {
        const yearMatch = value.match(/\d{4}/);
        if (yearMatch) person.birthYear = parseInt(yearMatch[0]);
      } else if (label.includes('birth') && label.includes('place')) {
        person.birthPlace = value;
      }
    });

    return person.name ? person : null;
  }

  function extractAncestryDetailView() {
    const person = {
      id: 'ancestry-detail-0',
      name: '',
      firstName: '',
      lastName: ''
    };

    // Ancestry detail view structure
    const rows = document.querySelectorAll('.recordFieldAndValue, tr[data-field]');
    rows.forEach(row => {
      const label = row.querySelector('.recordFieldLabel, .label, th')?.textContent?.toLowerCase() || '';
      const value = row.querySelector('.recordFieldValue, .value, td')?.textContent?.trim() || '';
      
      if ((label.includes('name') || label === 'name') && !person.name) {
        person.name = value;
        parseName(person);
      } else if (label.includes('age')) {
        person.age = value;
      } else if (label.includes('birth year') || label.includes('birth date')) {
        const yearMatch = value.match(/\d{4}/);
        if (yearMatch) person.birthYear = parseInt(yearMatch[0]);
      } else if (label.includes('birthplace') || label.includes('birth place')) {
        person.birthPlace = value;
      } else if (label.includes('gender') || label.includes('sex')) {
        person.gender = value;
      }
    });

    return person.name ? person : null;
  }

})();