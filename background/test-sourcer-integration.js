// Method to find WikiTree Sourcer's ID
async function findSourcerExtension() {
  // Get all extensions (requires management permission)
  // Add "management" to permissions in manifest.json temporarily
  
  const extensions = await chrome.management.getAll();
  const sourcer = extensions.find(ext => 
    ext.name.includes('WikiTree') || 
    ext.name.includes('Sourcer')
  );
  
  if (sourcer) {
    console.log('Found WikiTree Sourcer:', sourcer.id, sourcer.name);
    return sourcer.id;
  }
  
  return null;
}