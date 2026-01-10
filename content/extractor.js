(function() {
  if (window.bulkSourcerExtract) return;

  window.bulkSourcerExtract = function() {
    const url = window.location.href;
    let data;
    
    if (url.includes('familysearch.org')) {
      data = extractFamilySearch();
    } else if (url.includes('ancestry.com') || url.includes('ancestry.co.uk')) {
      data = extractAncestry();
    } else {
      return { error: 'Unsupported site', householdMembers: [] };
    }
    
    // Generate change note from record title
    data.changeNote = data.recordTitle || '';
    
    return data;
  };

  function extractRecordTitle() {
    // For Ancestry
    const ancestryCollection = document.querySelector('.collectionTitle');
    if (ancestryCollection) {
      const text = ancestryCollection.textContent.trim();
      // Parse "1861 England Census" format
      const match = text.match(/(\d{4})\s+(.+?)\s*Census/i);
      if (match) {
        const year = match[1];
        let location = match[2].trim();
        // Clean up location
        location = location.replace(/United States|U\.?S\.?/i, 'United States');
        return `${year} Census - ${location}`;
      }
      return text;
    }
    
    // For FamilySearch
    const fsTitle = document.querySelector('h2[data-centered] .printCss_pwej6p2, h2 div');
    if (fsTitle) {
      const text = fsTitle.textContent.trim();
      // Parse "Census • England and Wales, Census, 1861" format
      const match = text.match(/([^,]+),\s*Census,\s*(\d{4})/i);
      if (match) {
        let location = match[1].trim();
        const year = match[2];
        // Clean up location
        location = location.replace(' and Wales', '').replace('United States', 'United States');
        return `${year} Census - ${location}`;
      }
      
      // Try simpler pattern
      const yearMatch = text.match(/(\d{4})/);
      if (yearMatch && text.toLowerCase().includes('census')) {
        return `${yearMatch[1]} Census`;
      }
      
      return text;
    }
    
    return '';
  }

  function extractFamilySearch() {
    const data = {
      site: 'familysearch',
      sourceType: 'census',
      sourceUrl: window.location.href,
      householdMembers: [],
      censusYear: null,
      recordTitle: extractRecordTitle()
    };

    // Extract census year
    const yearMatch = document.body.textContent.match(/(\d{4})\s*(Census|United States Census)/i);
    if (yearMatch) {
      data.censusYear = parseInt(yearMatch[1]);
    }

    // Find household table
    const tables = document.querySelectorAll('table');
    for (const table of tables) {
      const headerCells = table.querySelectorAll('th');
      const headers = Array.from(headerCells).map(th => th.textContent.trim().toLowerCase());
      
      if (headers.some(h => h.includes('name')) && 
          (headers.some(h => h.includes('age')) || headers.some(h => h.includes('relation')))) {
        
        const rows = table.querySelectorAll('tbody tr, tr:not(:first-child)');
        rows.forEach((row, index) => {
          if (row.querySelector('th')) return;
          
          const cells = Array.from(row.querySelectorAll('td'));
          if (cells.length < 2) return;
          
          const member = parseRow(cells, headers, index, data.censusYear);
          if (member && member.name) {
            data.householdMembers.push(member);
          }
        });
        
        if (data.householdMembers.length > 0) break;
      }
    }

    return data;
  }

  function extractAncestry() {
    const data = {
      site: 'ancestry',
      sourceType: 'census',
      sourceUrl: window.location.href,
      householdMembers: [],
      censusYear: null,
      recordTitle: extractRecordTitle()
    };

    // Extract census year
    const pageText = document.body.textContent;
    const yearMatch = pageText.match(/(\d{4})\s*(United States|U\.?S\.?|Federal|England|Wales|Scotland)?\s*Census/i);
    if (yearMatch) {
      data.censusYear = parseInt(yearMatch[1]);
    }

    // Find household table
    const tables = document.querySelectorAll('table');
    for (const table of tables) {
      const headerRow = table.querySelector('tr');
      if (!headerRow) continue;
      
      const headerCells = headerRow.querySelectorAll('th, td');
      const headers = Array.from(headerCells).map(cell => cell.textContent.trim().toLowerCase());
      
      if (headers.some(h => h.includes('name')) && 
          (headers.some(h => h.includes('age')) || headers.some(h => h.includes('relation')))) {
        
        const rows = table.querySelectorAll('tr');
        let isFirstRow = true;
        
        rows.forEach((row, index) => {
          if (isFirstRow && row.querySelector('th')) {
            isFirstRow = false;
            return;
          }
          if (isFirstRow) isFirstRow = false;
          
          const cells = Array.from(row.querySelectorAll('td'));
          if (cells.length < 2) return;
          
          const member = parseRow(cells, headers, index, data.censusYear);
          if (member && member.name) {
            data.householdMembers.push(member);
          }
        });
        
        if (data.householdMembers.length > 0) break;
      }
    }

    return data;
  }

  function parseRow(cells, headers, index, censusYear) {
    const member = {
      id: `ext-${index}`,
      name: '',
      firstName: '',
      lastName: '',
      middleName: '',
      age: '',
      birthYear: null,
      relationship: '',
      gender: '',
      birthPlace: '',
      occupation: ''
    };

    cells.forEach((cell, cellIndex) => {
      const header = headers[cellIndex] || '';
      const value = cell.textContent.trim();
      
      if (header.includes('name') || (cellIndex === 0 && !header)) {
        const link = cell.querySelector('a');
        member.name = link ? link.textContent.trim() : value;
        parseName(member);
      } else if (header.includes('relation')) {
        member.relationship = value;
      } else if (header.includes('sex') || header.includes('gender')) {
        member.gender = value;
      } else if (header.includes('age')) {
        member.age = value;
        if (censusYear) {
          const ageNum = parseInt(value);
          if (!isNaN(ageNum)) {
            member.birthYear = censusYear - ageNum;
          }
        }
      } else if (header.includes('birth') && header.includes('place')) {
        member.birthPlace = value;
      } else if (header.includes('occupation')) {
        member.occupation = value;
      }
    });

    return member;
  }

  function parseName(member) {
    if (!member.name) return;
    
    member.name = member.name.replace(/\s+/g, ' ').trim();
    const parts = member.name.split(' ');
    
    if (parts.length >= 1) {
      member.firstName = parts[0];
    }
    if (parts.length >= 2) {
      member.lastName = parts[parts.length - 1];
    }
    if (parts.length > 2) {
      member.middleName = parts.slice(1, -1).join(' ');
    }
  }
})();