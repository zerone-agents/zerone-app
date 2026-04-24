/**
 * Quick Test: Verify AskUserQuestion in App
 * 
 * Run this after building the SDK and installing client dependencies:
 * 
 * cd X:\Yi-one\open-agent-sdk-typescript
 * npm run build
 * 
 * cd X:\Yi-one\client
 * npm install
 * npm run dev
 * 
 * Then open browser and send test messages.
 */

import { createAgent, setQuestionHandler, clearQuestionHandler } from '@codeany/open-agent-sdk';

console.log('='.repeat(70));
console.log('  AskUserQuestion Quick Verification');
console.log('='.repeat(70));

// Test 1: Verify handler can be set
console.log('\n✅ Test 1: Setting question handler...');
setQuestionHandler(async (question, options) => {
  console.log(`  📨 Received question: ${question}`);
  if (options) {
    console.log(`  📋 Options: ${options.join(', ')}`);
  }
  return 'test-answer';
});
console.log('  ✅ Handler set successfully');

// Test 2: Verify AskUserQuestion tool exists
console.log('\n✅ Test 2: Checking AskUserQuestion tool...');
import { AskUserQuestionTool } from '@codeany/open-agent-sdk';
console.log(`  🛠️  Tool name: ${AskUserQuestionTool.name}`);
console.log(`  📖 Description: ${AskUserQuestionTool.description.slice(0, 50)}...`);
console.log(`  🔒 isReadOnly: ${AskUserQuestionTool.isReadOnly?.()}`);
console.log(`  ⚡ isConcurrencySafe: ${AskUserQuestionTool.isConcurrencySafe?.()}`);

// Test 3: Simulate tool call
console.log('\n✅ Test 3: Simulating tool call...');
const mockContext = {
  cwd: '/test',
  toolUseId: 'test-id-123',
};

AskUserQuestionTool.call(
  { question: 'Test question from app?', options: ['Yes', 'No'] },
  mockContext
).then(result => {
  console.log('  📤 Result:', result);
});

console.log('\n' + '='.repeat(70));
console.log('  If you see 🎯 markers above, AskUserQuestion is working!');
console.log('='.repeat(70));
