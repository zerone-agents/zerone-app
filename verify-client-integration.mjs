/**
 * Static Code Verification for Client-Side AskUserQuestion Integration
 * 
 * Verifies that the client code has all necessary changes to support
 * the AskUserQuestion tool properly.
 */

import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

const CLIENT_DIR = 'src';

// ANSI color codes
const GREEN = '\x1b[32m';
const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';
const RESET = '\x1b[0m';

function check(text, condition) {
  if (condition) {
    console.log(`${GREEN}✓${RESET} ${text}`);
    return true;
  } else {
    console.log(`${RED}✗${RESET} ${text}`);
    return false;
  }
}

function checkFileContent(filePath, description, checks) {
  console.log(`\n${YELLOW}Checking: ${filePath}${RESET}`);
  try {
    const fullPath = join(CLIENT_DIR, filePath);
    if (!existsSync(fullPath)) {
      console.log(`${RED}✗${RESET} File does not exist: ${fullPath}`);
      return false;
    }
    const content = readFileSync(fullPath, 'utf-8');
    let allPassed = true;
    
    for (const { name, test } of checks) {
      const passed = test(content);
      check(name, passed);
      if (!passed) allPassed = false;
    }
    
    return allPassed;
  } catch (err) {
    console.log(`${RED}✗${RESET} Failed to read file: ${err.message}`);
    return false;
  }
}

console.log('='.repeat(70));
console.log('  Client-Side AskUserQuestion Integration Verification');
console.log('='.repeat(70));

let allTestsPassed = true;

// Test 1: Check agent-client.ts
allTestsPassed &= checkFileContent(
  'lib/agent-client.ts',
  'Agent Client Setup',
  [
    { 
      name: 'Imports setQuestionHandler from SDK',
      test: (c) => c.includes('setQuestionHandler') && c.includes('@codeany/open-agent-sdk')
    },
    { 
      name: 'Imports registerPendingQuestion',
      test: (c) => c.includes('registerPendingQuestion')
    },
    { 
      name: 'Imports resolvePendingQuestion',
      test: (c) => c.includes('resolvePendingQuestion')
    },
    { 
      name: 'Calls setQuestionHandler',
      test: (c) => /setQuestionHandler\s*\(/.test(c)
    },
    { 
      name: 'Registers pending question in handler',
      test: (c) => c.includes('registerPendingQuestion(question, options)')
    },
    { 
      name: 'Sends user_question SSE event',
      test: (c) => c.includes("type: 'user_question'")
    },
    { 
      name: 'Waits for promise resolution',
      test: (c) => c.includes('await promise') && c.includes('return answer')
    }
  ]
);

// Test 2: Check question-registry.ts
allTestsPassed &= checkFileContent(
  'lib/question-registry.ts',
  'Question Registry',
  [
    { 
      name: 'File exists',
      test: (c) => c.length > 0
    },
    { 
      name: 'Has registerPendingQuestion function',
      test: (c) => c.includes('export function registerPendingQuestion')
    },
    { 
      name: 'Has resolvePendingQuestion function',
      test: (c) => c.includes('export function resolvePendingQuestion')
    },
    { 
      name: 'Has getPendingQuestions function',
      test: (c) => c.includes('export function getPendingQuestions')
    },
    { 
      name: 'Has clearPendingQuestions function',
      test: (c) => c.includes('export function clearPendingQuestions')
    },
    { 
      name: 'Has 5 minute timeout',
      test: (c) => c.includes('5 * 60 * 1000')
    }
  ]
);

// Test 3: Check useSSEStream.ts
allTestsPassed &= checkFileContent(
  'hooks/useSSEStream.ts',
  'SSE Stream Handler',
  [
    { 
      name: 'SSECallbacks has onUserQuestion',
      test: (c) => c.includes('onUserQuestion')
    },
    { 
      name: 'Handles user_question event type',
      test: (c) => c.includes("case 'user_question'")
    },
    { 
      name: 'Proxies onUserQuestion callback',
      test: (c) => c.includes('onUserQuestion:')
    }
  ]
);

// Test 4: Check stream-session-manager.ts
allTestsPassed &= checkFileContent(
  'lib/stream-session-manager.ts',
  'Stream Session Manager',
  [
    { 
      name: 'Dispatches user-question window event',
      test: (c) => c.includes("new CustomEvent('user-question'")
    }
  ]
);

// Test 5: Check ChatView.tsx
allTestsPassed &= checkFileContent(
  'components/chat/ChatView.tsx',
  'Chat View Component',
  [
    { 
      name: 'Has pendingQuestions state',
      test: (c) => c.includes('pendingQuestions')
    },
    { 
      name: 'Listens to user-question events',
      test: (c) => c.includes("'user-question'")
    },
    { 
      name: 'Has handleAnswerQuestion function',
      test: (c) => c.includes('handleAnswerQuestion')
    },
    { 
      name: 'Posts to /api/chat/question',
      test: (c) => c.includes("'/api/chat/question'")
    },
    { 
      name: 'Renders question UI',
      test: (c) => c.includes('pendingQuestions.length > 0')
    }
  ]
);

// Test 6: Check API route
allTestsPassed &= checkFileContent(
  'app/api/chat/question/route.ts',
  'Question API Route',
  [
    { 
      name: 'File exists',
      test: (c) => c.length > 0
    },
    { 
      name: 'Exports POST handler',
      test: (c) => c.includes('export async function POST')
    },
    { 
      name: 'Validates questionId and answer',
      test: (c) => c.includes('questionId') && c.includes('answer')
    },
    { 
      name: 'Calls resolvePendingQuestion',
      test: (c) => c.includes('resolvePendingQuestion')
    },
    { 
      name: 'Returns success response',
      test: (c) => c.includes('{ success: true }')
    }
  ]
);

// Test 7: Check types
allTestsPassed &= checkFileContent(
  'types/index.ts',
  'Type Definitions',
  [
    { 
      name: 'SSEEventType includes user_question',
      test: (c) => c.includes("| 'user_question'")
    }
  ]
);

// Summary
console.log('\n' + '='.repeat(70));
if (allTestsPassed) {
  console.log(`${GREEN}✓ All client-side checks passed!${RESET}`);
  console.log('\nIntegration verified:');
  console.log('  1. ✅ Agent Client sets up question handler');
  console.log('  2. ✅ Question registry manages pending questions');
  console.log('  3. ✅ SSE stream handles user_question events');
  console.log('  4. ✅ Stream manager dispatches window events');
  console.log('  5. ✅ ChatView renders question UI');
  console.log('  6. ✅ API route accepts answers');
  console.log('  7. ✅ Type definitions include user_question');
} else {
  console.log(`${RED}✗ Some checks failed${RESET}`);
  console.log('Please review the failed checks above.');
  process.exit(1);
}
console.log('='.repeat(70));
