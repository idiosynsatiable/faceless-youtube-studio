import { lockCanon, registerProject, recordDefect, stateRoot, canonicalDigest, verifyRevision, saveReview, checkpoint } from '../src/fnj/standard11.mjs';
const [command,...args]=process.argv.slice(2);
try {
  const root=stateRoot();
  switch(command){
    case 'register': registerProject(root,args[0],args[1]);console.log('FNJ scope registered; legacy jobs blocked.');break;
    case 'defect': recordDefect(root,args[0],args[1],args[2]);console.log('Defect event recorded.');break;
    case 'lock': {const canon=lockCanon(root,args[0],args[1]);console.log(JSON.stringify({locked:true,canonHash:canonicalDigest(canon)},null,2));break;}
    case 'review': saveReview(root,args[0],args[1],args[2]);console.log('Independent review stored; not release approval.');break;
    case 'check': {const result=verifyRevision(root,args[0],args[1],args[2]);if(result.revision)checkpoint(root,args[0],args[1],result);console.log(JSON.stringify(result,null,2));if(!result.reviewReady)process.exitCode=1;break;}
    default: throw new Error('Usage: register <user> <project> | defect <user> <project> <event.json> | lock <spec.json> <asset-dir> | review <user> <project> <review.json> | check <user> <project> <revision-dir>');
  }
} catch(error){console.error(error.message);process.exitCode=1;}
